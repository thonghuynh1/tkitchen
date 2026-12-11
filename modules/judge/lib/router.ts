import type { BoardTrigger, DispatcherTrigger, PingAnswerRow } from "../../triggers/index.ts";
import type { Clock, Ids, Scheduler } from "../../platform/index.ts";
import type {
  JudgeCaps,
  JudgeCards,
  JudgeChat,
  JudgeChatEntry,
  JudgeGrant,
  JudgeInput,
  JudgeLabels,
  JudgeOutcome,
  JudgeOwner,
  JudgePlans,
  JudgeReadiness,
  JudgeReplies,
  JudgeRunner,
  JudgeStore,
} from "./contract.ts";
import {
  commitSession,
  errorDetail,
  planIdOfState,
  prepareSession,
  replayUnposted,
  retryPrompt,
  runWithSummary,
} from "./judge-commit.ts";
import { JudgeGate, mintGrant } from "./judge-gate.ts";
import { LabelProjector, retryDelay, retryUntil } from "./label-projection.ts";
import { groupTriggersByCard, pingAuthorsOf } from "./session-outbox.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { ReplyPoster } from "./reply-poster.ts";
import { recoverStore } from "./start-recovery.ts";
import { validateMoves } from "./moves.ts";

export interface JudgeRouterDeps {
  store: JudgeStore;
  runner: JudgeRunner;
  labels: JudgeLabels;
  replies: JudgeReplies;
  cards: JudgeCards;
  chat: JudgeChat;
  owner: JudgeOwner;
  clock: Clock;
  scheduler: Scheduler;
  ids: Ids;
  caps: JudgeCaps;
  guide: string;
  pingIdFor: (cardKey: string, entryKey: string) => string;
  plans?: JudgePlans;
  log?: (message: string) => void;
}

interface LiveSession {
  sessionKey: string;
  cardKey: string;
  deadlineAt: string;
  controller: AbortController;
  phase: "running" | "settling" | "posting";
  settled: boolean;
  started: boolean;
  durable: boolean;
  grant: JudgeGrant;
  mustSummarize: boolean;
  uptoSeq: number;
  wake: boolean;
  task: Promise<void>;
  markIdle: () => void;
  pings: BoardTrigger[];
  dispatcherTriggers: DispatcherTrigger[];
  linesBySeq: Map<number, JudgeChatEntry>;
}

const FIRST_ATTEMPT = 0;
const ATTEMPT_STEP = 1;
const ABORT_GRACE_MS = 10_000;
const SHUTDOWN_GRACE_MS = 5_000;
const HOUR_MS = 3_600_000;
const CRASH_SETTLE_TURNS = 28;

function isProcessCrash(error: unknown): boolean {
  return error instanceof ProcessCrash;
}

export class JudgeRouter {
  private readonly deps: JudgeRouterDeps;
  private readonly gate: JudgeGate;
  private readonly projector: LabelProjector;
  private readonly live = new Map<string, LiveSession>();
  private readonly pending = new Set<Promise<void>>();
  private readonly poster: ReplyPoster;
  private readonly startRetryAttempts = new Map<string, number>();
  private readiness: JudgeReadiness | null = null;
  private readinessEpoch = FIRST_ATTEMPT;
  private drainScheduled = false;
  private draining = false;
  private drainAgain = false;
  private starting = false;
  private stopped = false;
  private generation = 0;
  private crash: ProcessCrash | null = null;

  constructor(deps: JudgeRouterDeps) {
    this.deps = deps;
    this.gate = new JudgeGate({
      cards: deps.cards,
      chat: deps.chat,
      clock: deps.clock,
      currentPlanId: (cardKey): ReturnType<typeof planIdOfState> => planIdOfState(this.loadPlanState(cardKey)),
      sessionLive: (sessionKey): boolean => this.sessionRunning(sessionKey),
    });
    this.projector = new LabelProjector({
      eligiblePings: (): BoardTrigger[] => deps.store.eligiblePings(),
      generation: (): number => this.generation,
      isLiveCard: (cardKey): boolean => deps.cards.isLive(cardKey),
      labels: deps.labels,
      noteError: (error): void => {
        this.noteError(error);
      },
      pingAnswers: (): PingAnswerRow[] => deps.store.pingAnswers(),
      scheduler: deps.scheduler,
      stopped: (): boolean => this.stopped,
    });
    this.poster = new ReplyPoster({
      clock: deps.clock,
      host: {
        crashed: (): boolean => this.crash !== null,
        generation: (): number => this.generation,
        noteError: (error): void => {
          this.noteError(error);
        },
        released: (cardKey): void => {
          this.released(cardKey);
        },
        stopped: (): boolean => this.stopped,
        track: this.track.bind(this),
      },
      owner: deps.owner,
      plans: deps.plans,
      project: (cardKey, entryKey): void => {
        this.projector.project(cardKey, entryKey, { answer: "replied", reason: null });
      },
      replies: deps.replies,
      scheduler: deps.scheduler,
      store: deps.store,
    });
  }

  private sessionRunning(sessionKey: string): boolean {
    return [...this.live.values()].some((live) => live.sessionKey === sessionKey && live.phase === "running");
  }

  private holdsReplay(cardKey: string): boolean {
    for (const row of this.deps.store.unpostedSessions()) {
      if (row.cardId === cardKey) {
        return true;
      }
    }
    return false;
  }

  private released(cardKey: string): void {
    try {
      this.announceReplayed(cardKey);
    } catch (error) {
      this.replayFailed(error);
    } finally {
      this.notify();
    }
  }

  private announceReplayed(cardKey: string): void {
    const plans = this.deps.plans ?? null;
    if (plans !== null && typeof plans.onReplayed === "function") {
      plans.onReplayed(cardKey);
    }
  }

  private replayFailed(error: unknown): void {
    if (isProcessCrash(error)) {
      throw error;
    }
    this.noteLog(`waiter: the plan did not resume after a replay (${String(error)})`);
  }

  private noteLog(text: string): void {
    if (typeof this.deps.log === "function") {
      this.deps.log(text);
    }
  }

  sessionSlots(): { sessionKey: string; cardKey: string }[] {
    return [...this.live.values()].map((session) => ({ sessionKey: session.sessionKey, cardKey: session.cardKey }));
  }

  notify(): void {
    if (this.stopped || this.crash !== null || this.starting) return;
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    this.scheduleDrain();
  }

  private isCurrent(generation: number): boolean {
    return !this.stopped && generation === this.generation;
  }

  private async retryLater(task: () => boolean): Promise<void> {
    return retryUntil(task, {
      generation: (): number => this.generation,
      noteError: (error): void => {
        this.noteError(error);
      },
      scheduler: this.deps.scheduler,
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.starting = true;
    this.readiness = null;
    this.readinessEpoch += ATTEMPT_STEP;
    const generation = this.generation;
    const now = this.deps.clock.now().toISOString();
    const recovery = await recoverStore({
      isCurrent: (): boolean => this.isCurrent(generation),
      recover: (): void => {
        this.deps.store.recoverAtStart(now);
      },
      retryLater: async (task): Promise<void> => this.retryLater(task),
    });
    if (recovery === "superseded") return;
    this.projector.rebuildAll();
    await this.ensureReadiness();
    if (!this.isCurrent(generation)) return;
    await replayUnposted(
      {
        chat: this.deps.chat,
        isCurrent: (): boolean => this.isCurrent(generation),
        post: async (session): Promise<void> => this.poster.post(session),
      },
      this.deps.store.unpostedSessions(),
    );
    if (!this.isCurrent(generation)) return;
    if (this.crash !== null) throw this.crash;
    this.starting = false;
    await this.drain();
  }

  async retry(cardKey: string, entryKey: string): Promise<"retried" | "not-retryable"> {
    if (this.stopped || !this.deps.store.clearNotAnswered(this.deps.pingIdFor(cardKey, entryKey))) {
      return "not-retryable";
    }
    this.readiness = null;
    this.readinessEpoch += ATTEMPT_STEP;
    try {
      this.projector.project(cardKey, entryKey, { answer: null, reason: null });
    } finally {
      this.notify();
    }
    return "retried";
  }

  cardArchived(cardKey: string): void {
    if (this.stopped) return;
    for (const session of this.live.values()) {
      if (session.cardKey === cardKey) this.abortSession(session, "archived");
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.starting = false;
    this.generation += 1;
    this.drainScheduled = false;
    const sessions = [...this.live.values()];
    for (const session of sessions) session.controller.abort();
    if (sessions.length > 0) {
      await Promise.race([
        Promise.allSettled(sessions.map((session) => session.task)),
        this.deps.scheduler.sleep(SHUTDOWN_GRACE_MS),
      ]);
      try {
        this.deps.store.abandonRunning(
          sessions.map((session) => session.sessionKey),
          this.deps.clock.now().toISOString(),
        );
      } catch (error) {
        if (isProcessCrash(error)) {
          throw error;
        }
      }
    }
    for (const session of sessions) {
      session.durable = true;
      this.releaseSlot(session);
    }
    this.pending.clear();
  }

  private failSession(session: LiveSession, failure: string, reason: string, project = true): void {
    if (!session.started) return;
    this.endSession(
      session,
      () => {
        this.deps.store.failSession({
          endedAt: this.deps.clock.now().toISOString(),
          failure,
          reason,
          sessionId: session.sessionKey,
          token: session.sessionKey,
        });
      },
      project,
    );
  }

  private endSession(session: LiveSession, write: () => void, project = false): void {
    const complete = (): boolean => {
      try {
        write();
      } catch (error) {
        if (isProcessCrash(error)) {
          throw error;
        }
        return false;
      }
      session.durable = true;
      if (project) {
        for (const ping of session.pings) {
          this.projector.reproject(session.cardKey, ping.meta.entryId);
        }
      }
      this.releaseSlot(session);
      return true;
    };
    if (!complete()) {
      void this.retryLater(complete);
    }
  }

  private abortSession(session: LiveSession, why: "deadline" | "archived"): void {
    if (this.stopped || session.phase !== "running" || this.live.get(session.sessionKey) !== session) return;
    session.phase = "settling";
    try {
      if (why === "deadline") this.failSession(session, "timed out", "waiter timed out");
      else this.failSession(session, "card archived", "card archived", false);
    } finally {
      session.controller.abort();
      this.deps.scheduler
        .sleep(ABORT_GRACE_MS)
        .then(() => {
          if (!this.stopped) this.releaseSlot(session);
        })
        .catch((error: unknown) => this.noteError(error));
    }
  }

  private releaseSlot(session: LiveSession): void {
    if (!session.settled || !(session.durable || this.stopped)) return;
    if (this.live.get(session.sessionKey) === session) {
      this.live.delete(session.sessionKey);
      session.markIdle();
      if (session.wake) {
        this.notify();
      } else {
        this.scheduleStartRetry(session.cardKey, () => {
          this.notify();
        });
      }
    }
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
    if (this.crash !== null) {
      const crash = this.crash;
      this.crash = null;
      throw crash;
    }
  }

  private track(task: Promise<void>): void {
    this.pending.add(task);
    const done = (): void => {
      this.pending.delete(task);
    };
    task.then(done, done);
  }

  private scheduleDrain(): void {
    if (this.drainScheduled || this.stopped) return;
    this.drainScheduled = true;
    const generation = this.generation;
    let sleeping: Promise<void>;
    try {
      sleeping = this.deps.scheduler.sleep(0);
    } catch (error) {
      this.drainScheduled = false;
      this.noteError(error);
      return;
    }
    this.track(this.drainAfter(sleeping, generation));
  }

  private async drainAfter(sleeping: Promise<void>, generation: number): Promise<void> {
    try {
      await sleeping;
      if (this.stopped || generation !== this.generation) return;
      this.drainScheduled = false;
      await this.drain();
    } catch (error) {
      if (generation === this.generation) this.drainScheduled = false;
      this.noteError(error);
    }
  }

  private noteError(error: unknown): void {
    if (isProcessCrash(error) && error instanceof ProcessCrash) {
      this.crash = error;
      this.stopped = true;
    }
  }

  private loadPlanState(cardKey: string): ReturnType<NonNullable<JudgeRouterDeps["plans"]>["loadStateForCard"]> {
    const plans = this.deps.plans ?? null;
    if (plans === null) {
      return null;
    }
    return plans.loadStateForCard(cardKey);
  }

  private async ensureReadiness(): Promise<JudgeReadiness> {
    if (this.readiness !== null) {
      return this.readiness;
    }
    const epoch = this.readinessEpoch;
    const checked = await this.deps.runner.check();
    if (epoch !== this.readinessEpoch) {
      return this.recheckUnlessStopped(checked);
    }
    this.readiness = checked;
    if (!checked.ready) {
      this.deps.log?.("waiter: no judge on this host (" + checked.reason + ")");
    }
    return checked;
  }

  private async recheckUnlessStopped(checked: Readonly<JudgeReadiness>): Promise<JudgeReadiness> {
    return this.stopped ? checked : this.ensureReadiness();
  }

  private markCardNotAnswered(pings: BoardTrigger[], reason: string): void {
    const byCard = new Map<string, BoardTrigger[]>();
    for (const ping of pings) {
      const group = byCard.get(ping.meta.cardId) ?? [];
      group.push(ping);
      byCard.set(ping.meta.cardId, group);
    }
    for (const [cardKey, group] of byCard) {
      if (!this.deps.cards.isLive(cardKey)) continue;
      try {
        this.deps.store.markNotAnswered({
          triggerIds: group.map((ping) => ping.id),
          cardId: cardKey,
          reason,
        });
      } catch (error) {
        if (isProcessCrash(error)) throw error;
        this.scheduleStartRetry(cardKey, () => {
          this.notify();
        });
        return;
      }
      this.startRetryAttempts.delete(cardKey);
      for (const ping of group) {
        this.projector.reproject(cardKey, ping.meta.entryId);
      }
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    if (this.stopped || this.crash !== null || this.starting) return;
    this.draining = true;
    try {
      do {
        this.drainAgain = false;
        await this.drainOnce();
      } while (this.drainAgain && !this.stopped);
    } catch (error) {
      this.noteError(error);
      if (isProcessCrash(error)) throw error;
    } finally {
      this.draining = false;
    }
  }

  private async drainOnce(): Promise<void> {
    if (this.live.size >= this.deps.caps.maxParallel) return;
    const epoch = this.readinessEpoch;
    const readiness = await this.ensureReadiness();
    if (this.stopped) return;
    if (epoch !== this.readinessEpoch) return this.drainOnce();
    const eligible = this.deps.store.eligiblePings().filter((ping) => this.deps.cards.isLive(ping.meta.cardId));
    const eligibleDispatcher = (this.deps.store.eligibleDispatcherTriggers?.() ?? []).filter((trigger) =>
      this.deps.cards.isLive(trigger.meta.cardId),
    );
    if (!readiness.ready) {
      this.markCardNotAnswered(eligible, "no waiter on this host");
      return;
    }
    const byCard = groupTriggersByCard(eligible, eligibleDispatcher);
    for (const [cardKey, { pings, dispatcherTriggers }] of byCard) {
      if (this.stopped) return;
      if (this.live.size >= this.deps.caps.maxParallel) return;
      if ([...this.live.values()].some((session) => session.cardKey === cardKey && session.phase === "settling"))
        continue;
      if (this.holdsReplay(cardKey)) continue;
      const now = this.deps.clock.now();
      const since = new Date(now.getTime() - HOUR_MS).toISOString();
      if (this.deps.store.startsSince(cardKey, since) >= this.deps.caps.maxPerHour) {
        this.markCardNotAnswered(pings, "waiter limit reached, try later");
        continue;
      }
      const planState = this.loadPlanState(cardKey);
      const prepared = prepareSession(this.deps, { cardKey, dispatcherTriggers, pings, planState });
      if (prepared === null) continue;
      const { built, linesBySeq } = prepared;
      const sessionPings = prepared.pings;
      const token = this.deps.ids.next();
      const startedAt = now.toISOString();
      if (!this.tryTakeHold(cardKey, token, startedAt)) continue;
      const deadlineAt = new Date(now.getTime() + this.deps.caps.timeoutMs).toISOString();
      let markIdle: () => void = () => undefined;
      const slotIdle = new Promise<void>((resolve) => {
        markIdle = resolve;
      });
      const session: LiveSession = {
        sessionKey: token,
        cardKey,
        deadlineAt,
        pings: sessionPings,
        dispatcherTriggers,
        linesBySeq,
        controller: new AbortController(),
        grant: mintGrant({
          cardKey,
          expiresAt: deadlineAt,
          planId: planIdOfState(planState),
          sessionKey: token,
          spentTokens: built.usedTokens,
        }),
        mustSummarize: built.mustSummarize,
        uptoSeq: built.uptoSeq,
        phase: "running",
        settled: false,
        started: false,
        durable: false,
        wake: true,
        task: Promise.resolve(),
        markIdle,
      };
      this.live.set(token, session);
      try {
        const deadline = this.deps.scheduler.sleep(this.deps.caps.timeoutMs);
        deadline.catch((error: unknown) => this.noteError(error));
        deadline
          .then(() => {
            this.abortSession(session, "deadline");
          })
          .catch((error: unknown) => this.noteError(error));
      } catch (error) {
        this.noteError(error);
      }
      this.guardStart(session, () => {
        for (const ping of sessionPings) {
          this.deps.labels.setAnswer(cardKey, ping.meta.entryId, "thinking", null);
        }
      });
      for (let turn = FIRST_ATTEMPT; turn < CRASH_SETTLE_TURNS; turn += ATTEMPT_STEP) await Promise.resolve();
      if (this.crash !== null) {
        session.settled = true;
        session.durable = true;
        this.releaseSlot(session);
        return;
      }
      if (this.stopped || session.phase !== "running") {
        this.abandonStart(session);
        return;
      }
      const triggerIds = [...sessionPings.map((ping) => ping.id), ...dispatcherTriggers.map((trigger) => trigger.id)];
      this.guardStart(session, () => {
        this.deps.store.startSession({
          id: token,
          cardId: cardKey,
          triggerIds,
          startedAt,
          deadlineAt,
        });
      });
      session.started = true;
      this.startRetryAttempts.delete(cardKey);
      session.task = this.settle(session, built.prompt).catch((error: unknown) => this.noteError(error));
      this.track(slotIdle);
    }
  }

  private guardStart(session: LiveSession, write: () => void): void {
    try {
      write();
    } catch (error) {
      if (isProcessCrash(error)) {
        session.settled = true;
        session.durable = true;
        this.releaseSlot(session);
      } else {
        this.abandonStart(session);
      }
      throw error;
    }
  }

  private abandonStart(session: LiveSession): void {
    session.settled = true;
    session.wake = false;
    session.phase = "settling";
    this.endSession(
      session,
      () => {
        this.deps.store.releaseHold(session.cardKey, session.sessionKey);
      },
      true,
    );
  }

  private scheduleStartRetry(cardKey: string, action: () => void): void {
    const attempt = this.startRetryAttempts.get(cardKey) ?? 0;
    this.startRetryAttempts.set(cardKey, attempt + 1);
    const delay = retryDelay(attempt);
    const generation = this.generation;
    let sleeping: Promise<void>;
    try {
      sleeping = this.deps.scheduler.sleep(delay);
    } catch (error) {
      this.noteError(error);
      return;
    }
    sleeping
      .then(() => {
        if (this.stopped || generation !== this.generation) return;
        action();
      })
      .catch((error: unknown) => this.noteError(error));
  }

  private tryTakeHold(cardKey: string, token: string, startedAt: string): boolean {
    try {
      return this.deps.store.takeHold(cardKey, token, startedAt);
    } catch (error) {
      if (isProcessCrash(error)) {
        throw error;
      }
      this.scheduleStartRetry(cardKey, () => {
        this.notify();
      });
      throw error;
    }
  }

  private hasActivePause(cardKey: string): boolean {
    const plans = this.deps.plans ?? null;
    if (plans !== null && typeof plans.hasActivePause === "function") {
      return plans.hasActivePause(cardKey);
    }
    return false;
  }

  private async runJudge(session: LiveSession, prompt: string): Promise<JudgeOutcome> {
    const { signal } = session.controller;
    const input: JudgeInput = {
      cardId: session.cardKey,
      chatTools: this.gate.toolsFor(session.grant),
      hasActivePause: this.hasActivePause(session.cardKey),
      mustSummarize: session.mustSummarize,
      ownerId: this.deps.owner.id ?? null,
      pingAuthors: pingAuthorsOf(session.linesBySeq),
      pingSeqs: session.pings.map((ping) => ping.meta.seq),
      planState: this.loadPlanState(session.cardKey),
      prompt,
      sessionId: session.sessionKey,
    };
    try {
      return await runWithSummary({
        aborted: (): boolean => signal.aborted,
        first: async (): Promise<JudgeOutcome> => this.deps.runner.run(input, { signal }),
        required: session.mustSummarize,
        retry: async (): Promise<JudgeOutcome> =>
          this.deps.runner.run({ ...input, prompt: retryPrompt(prompt) }, { signal }),
      });
    } catch (error) {
      if (isProcessCrash(error)) throw error;
      return { detail: errorDetail(error), ok: false, reason: "error", sessionFile: null };
    }
  }

  private async settle(session: LiveSession, prompt: string): Promise<void> {
    const signal = session.controller.signal;
    try {
      const outcome = await this.runJudge(session, prompt);
      if (signal.aborted || this.stopped) return;
      const now = this.deps.clock.now().toISOString();
      if (!outcome.ok) {
        if (now > session.deadlineAt) this.failSession(session, "timed out", "waiter timed out");
        else
          this.failSession(
            session,
            outcome.detail,
            outcome.reason === "no-decide" ? "waiter gave no answer" : "waiter error",
          );
        return;
      }
      const refusedAtCommit = this.gate.check(session.grant);
      if (refusedAtCommit !== null) {
        if (now > session.deadlineAt) this.failSession(session, "timed out", "waiter timed out");
        else this.failSession(session, refusedAtCommit.refused, "waiter error");
        return;
      }
      const currentPlan = this.loadPlanState(session.cardKey);
      const committed = await commitSession(
        { scheduler: this.deps.scheduler, store: this.deps.store },
        {
          aborted: (): boolean => signal.aborted,
          cardKey: session.cardKey,
          dispatchers: session.dispatcherTriggers,
          linesBySeq: session.linesBySeq,
          moves: outcome.moves,
          now: (): Date => this.deps.clock.now(),
          pings: session.pings,
          planId: session.grant.planId,
          sessionFile: outcome.sessionFile,
          sessionKey: session.sessionKey,
          summary: outcome.summary ?? null,
          tokens: outcome.tokens,
          uptoSeq: session.uptoSeq,
          validate: (moves): string | null => {
            const validation = validateMoves(
              moves,
              session.pings.map((ping) => ping.meta.seq),
              {
                hasActivePause: this.hasActivePause(session.cardKey),
                ownerId: this.deps.owner.id ?? null,
                pingAuthors: pingAuthorsOf(session.linesBySeq),
                planState: currentPlan,
              },
            );
            if (validation.ok) return null;
            return validation.error;
          },
        },
      );
      if (committed.status === "invalid") {
        if (now > session.deadlineAt) this.failSession(session, "timed out", "waiter timed out");
        else this.failSession(session, "invalid moves: " + committed.error, "waiter error");
      } else if (committed.status === "applied") {
        session.durable = true;
        session.phase = "posting";
        await this.poster.post({
          cardKey: session.cardKey,
          linesBySeq: session.linesBySeq,
          moves: committed.plan.moves,
          planId: session.grant.planId,
          sessionKey: session.sessionKey,
          summary: committed.plan.summary,
        });
      } else if (this.deps.clock.now().toISOString() > session.deadlineAt) {
        this.failSession(session, "timed out", "waiter timed out");
      } else {
        this.endSession(session, () => {
          this.deps.store.releaseHold(session.cardKey, session.sessionKey);
        });
      }
    } catch (error) {
      this.noteError(error);
      throw error;
    } finally {
      session.settled = true;
      this.releaseSlot(session);
    }
  }
}
