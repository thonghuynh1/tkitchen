import { ProcessCrash } from "../../platform/index.ts";
import type { Clock, Ids, Scheduler } from "../../platform/index.ts";
import type { BoardTrigger, JudgeDisposition, JudgeSessionRow, PingAnswerRow } from "../../triggers/index.ts";
import type {
  JudgeCaps,
  JudgeCards,
  JudgeChat,
  JudgeChatEntry,
  JudgeLabels,
  JudgeMove,
  JudgeOutcome,
  JudgeOwner,
  JudgeReadiness,
  JudgeReplies,
  JudgeRunner,
  JudgeStore,
} from "./contract.ts";
import { LabelProjector, commitJudgment, escalatedText, retryDelay, retryUntil } from "./label-projection.ts";
import { validateMoves } from "./moves.ts";
import { buildJudgePrompt } from "./prompt.ts";
import { waiterReplyId } from "./reply-id.ts";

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
  log?: (message: string) => void;
}

interface LiveSession {
  sessionKey: string;
  cardKey: string;
  deadlineAt: string;
  controller: AbortController;
  phase: "running" | "settling" | "posting";
  settled: boolean;
  task: Promise<void>;
  markIdle: () => void;
  pings: BoardTrigger[];
  linesBySeq: Map<number, JudgeChatEntry>;
}

const FIRST_ATTEMPT = 0;
const ATTEMPT_STEP = 1;
const ABORT_GRACE_MS = 10_000;
const SHUTDOWN_GRACE_MS = 5_000;
const HOUR_MS = 3_600_000;
const BUSY_ERRCODE = 5;

function isProcessCrash(error: unknown): boolean {
  return error instanceof ProcessCrash;
}

function isBusyError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    if ("errcode" in error && error.errcode === BUSY_ERRCODE) return true;
    if ("code" in error && error.code === "SQLITE_BUSY") return true;
  }
  return (
    error instanceof Error && (error.message.includes("SQLITE_BUSY") || error.message.includes("database is locked"))
  );
}

function parseMoves(json: string | null): JudgeMove[] | null {
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const moves: JudgeMove[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) return null;
    const record: Record<string, unknown> = {};
    Object.assign(record, item);
    const to = record["to"];
    if (typeof to !== "number") return null;
    if (record["kind"] === "reply" && typeof record["text"] === "string") {
      moves.push({ kind: "reply", to, text: record["text"] });
    } else if (record["kind"] === "escalate" && typeof record["reason"] === "string") {
      moves.push({ kind: "escalate", to, reason: record["reason"] });
    } else {
      return null;
    }
  }
  return moves;
}

export class JudgeRouter {
  private readonly deps: JudgeRouterDeps;
  private readonly projector: LabelProjector;
  private readonly live = new Map<string, LiveSession>();
  private readonly pending = new Set<Promise<void>>();
  private readonly replyAttempts = new Map<string, number>();
  private readonly startRetryAttempts = new Map<string, number>();
  private readiness: JudgeReadiness | null = null;
  private readinessEpoch = FIRST_ATTEMPT;
  private drainScheduled = false;
  private draining = false;
  private drainAgain = false;
  private stopped = false;
  private generation = 0;
  private crash: ProcessCrash | null = null;

  constructor(deps: JudgeRouterDeps) {
    this.deps = deps;
    this.projector = new LabelProjector({
      generation: (): number => this.generation,
      labels: deps.labels,
      noteError: (error): void => {
        this.noteError(error);
      },
      pingAnswers: (): PingAnswerRow[] => deps.store.pingAnswers(),
      scheduler: deps.scheduler,
      stopped: (): boolean => this.stopped,
    });
  }

  sessionSlots(): { sessionKey: string; cardKey: string }[] {
    return [...this.live.values()].map((session) => ({ sessionKey: session.sessionKey, cardKey: session.cardKey }));
  }

  notify(): void {
    if (this.stopped || this.crash !== null) return;
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    this.scheduleDrain();
  }

  async start(): Promise<void> {
    this.stopped = false;
    const generation = this.generation;
    const now = this.deps.clock.now().toISOString();
    this.deps.store.recoverAtStart(now);
    this.rebuildLabels();
    const readiness = await this.deps.runner.check();
    if (this.stopped || generation !== this.generation) return;
    this.readiness = readiness;
    if (!readiness.ready) {
      this.deps.log?.("waiter: no judge on this host (" + readiness.reason + ")");
    }
    await this.replayUnposted(this.deps.store.unpostedSessions(), generation);
    if (this.stopped || generation !== this.generation) return;
    if (this.crash !== null) throw this.crash;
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
      if (session.settled) this.releaseSlot(session);
    }
    this.pending.clear();
  }

  private failSession(session: LiveSession, failure: string, reason: string, project = true): void {
    const complete = (): boolean => {
      if (!this.tryFailSession(session, failure, reason)) {
        return false;
      }
      if (project) {
        for (const ping of session.pings) {
          this.projector.project(session.cardKey, ping.meta.entryId, { answer: "not_answered", reason });
        }
      }
      return true;
    };
    if (complete()) {
      return;
    }
    void retryUntil(complete, {
      generation: (): number => this.generation,
      noteError: (error): void => {
        this.noteError(error);
      },
      scheduler: this.deps.scheduler,
    });
  }

  private tryFailSession(session: LiveSession, failure: string, reason: string): boolean {
    try {
      this.deps.store.failSession({
        endedAt: this.deps.clock.now().toISOString(),
        failure,
        reason,
        sessionId: session.sessionKey,
        token: session.sessionKey,
      });
      return true;
    } catch (error) {
      if (isProcessCrash(error)) {
        throw error;
      }
      return false;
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
          if (this.stopped) return;
          if (session.settled) {
            this.releaseSlot(session);
          }
        })
        .catch((error: unknown) => this.noteError(error));
    }
  }

  private releaseSlot(session: LiveSession): void {
    if (this.live.get(session.sessionKey) === session) {
      this.live.delete(session.sessionKey);
      session.markIdle();
      this.notify();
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

  private rebuildLabels(): void {
    const answered = new Set<string>();
    for (const row of this.deps.store.pingAnswers()) {
      if (!this.deps.cards.isLive(row.cardId)) continue;
      answered.add(row.triggerId);
      if (row.state === "judged") {
        this.projector.project(row.cardId, row.entryId, { answer: row.posted ? "replied" : "thinking", reason: null });
      } else if (row.state === "not_answered") {
        this.projector.project(row.cardId, row.entryId, { answer: "not_answered", reason: row.reason });
      } else {
        this.projector.project(row.cardId, row.entryId, { answer: "thinking", reason: null });
      }
    }
    for (const ping of this.deps.store.eligiblePings()) {
      if (!answered.has(ping.id) && this.deps.cards.isLive(ping.meta.cardId)) {
        this.projector.project(ping.meta.cardId, ping.meta.entryId, { answer: null, reason: null });
      }
    }
  }

  private async replayUnposted(sessions: readonly JudgeSessionRow[], generation: number): Promise<void> {
    const next = sessions[Symbol.iterator]().next();
    if (next.done === true || this.stopped || generation !== this.generation) {
      return;
    }
    const moves = parseMoves(next.value.movesJson);
    if (moves !== null) {
      await this.postReplies(
        next.value.id,
        next.value.cardId,
        moves,
        this.replayLines(next.value.id, next.value.cardId),
      );
    }
    await this.replayUnposted(sessions.slice(ATTEMPT_STEP), generation);
  }

  private replayLines(_sessionKey: string, cardKey: string): Map<number, JudgeChatEntry> {
    const lines = this.deps.chat.lines(cardKey);
    const bySeq = new Map<number, JudgeChatEntry>();
    for (const line of lines) bySeq.set(line.seq, line);
    return bySeq;
  }

  private async ensureReadiness(): Promise<JudgeReadiness> {
    if (this.readiness !== null) {
      return this.readiness;
    }
    const epoch = this.readinessEpoch;
    const checked = await this.deps.runner.check();
    if (epoch !== this.readinessEpoch) {
      return this.ensureReadiness();
    }
    this.readiness = checked;
    if (!checked.ready) {
      this.deps.log?.("waiter: no judge on this host (" + checked.reason + ")");
    }
    return checked;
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
      this.deps.store.markNotAnswered({
        triggerIds: group.map((ping) => ping.id),
        cardId: cardKey,
        reason,
      });
      for (const ping of group) {
        this.projector.project(cardKey, ping.meta.entryId, { answer: "not_answered", reason });
      }
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    if (this.stopped || this.crash !== null) return;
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
    const readiness = await this.ensureReadiness();
    if (this.stopped) return;
    const eligible = this.deps.store.eligiblePings().filter((ping) => this.deps.cards.isLive(ping.meta.cardId));
    if (!readiness.ready) {
      this.markCardNotAnswered(eligible, "no waiter on this host");
      return;
    }
    const byCard = new Map<string, BoardTrigger[]>();
    for (const ping of eligible) {
      const group = byCard.get(ping.meta.cardId) ?? [];
      group.push(ping);
      byCard.set(ping.meta.cardId, group);
    }
    for (const [cardKey, pings] of byCard) {
      if (this.stopped) return;
      if (this.live.size >= this.deps.caps.maxParallel) return;
      if ([...this.live.values()].some((session) => session.cardKey === cardKey && session.phase === "settling"))
        continue;
      const now = this.deps.clock.now();
      const since = new Date(now.getTime() - HOUR_MS).toISOString();
      if (this.deps.store.startsSince(cardKey, since) >= this.deps.caps.maxPerHour) {
        this.markCardNotAnswered(pings, "waiter limit reached, try later");
        continue;
      }
      const entries = this.deps.chat.lines(cardKey);
      const byEntry = new Map<string, JudgeChatEntry>();
      for (const line of entries) byEntry.set(line.entryId, line);
      const pingLines: JudgeChatEntry[] = [];
      let missing = false;
      for (const ping of pings) {
        const line = byEntry.get(ping.meta.entryId);
        if (line === undefined) missing = true;
        else pingLines.push(line);
      }
      if (missing) continue;
      const built = buildJudgePrompt({
        guide: this.deps.guide,
        card: cardKey,
        entries,
        pings: pingLines,
        owner: this.deps.owner.login(),
        contextWindow: readiness.contextWindow,
      });
      if (!built.ok) {
        this.markCardNotAnswered(pings, built.reason);
        continue;
      }
      const token = this.deps.ids.next();
      const startedAt = now.toISOString();
      if (!this.tryTakeHold(cardKey, token, startedAt)) continue;
      const deadlineAt = new Date(now.getTime() + this.deps.caps.timeoutMs).toISOString();
      const linesBySeq = new Map<number, JudgeChatEntry>();
      for (const line of pingLines) linesBySeq.set(line.seq, line);
      let markIdle: () => void = () => undefined;
      const slotIdle = new Promise<void>((resolve) => {
        markIdle = resolve;
      });
      const session: LiveSession = {
        sessionKey: token,
        cardKey,
        deadlineAt,
        pings,
        linesBySeq,
        controller: new AbortController(),
        phase: "running",
        settled: false,
        task: Promise.resolve(),
        markIdle,
      };
      this.live.set(token, session);
      let schedulingCrash = false;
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
        schedulingCrash = isProcessCrash(error);
      }
      if (schedulingCrash) {
        this.releaseSlot(session);
        return;
      }
      await Promise.resolve();
      if (this.crash !== null) {
        this.releaseSlot(session);
        this.abandonStart(cardKey, pings, token);
        return;
      }
      try {
        this.writeThinking(cardKey, pings);
        this.deps.store.startSession({
          id: token,
          cardId: cardKey,
          triggerIds: pings.map((ping) => ping.id),
          startedAt,
          deadlineAt,
        });
      } catch (error) {
        this.live.delete(session.sessionKey);
        session.markIdle();
        if (!isProcessCrash(error)) this.abandonStart(cardKey, pings, token);
        throw error;
      }
      this.startRetryAttempts.delete(cardKey);
      session.task = this.settle(session, built.prompt).catch((error: unknown) => this.noteError(error));
      this.track(slotIdle);
    }
  }

  private writeThinking(cardKey: string, pings: BoardTrigger[]): void {
    for (const ping of pings) {
      this.deps.labels.setAnswer(cardKey, ping.meta.entryId, "thinking", null);
    }
  }

  private abandonStart(cardKey: string, pings: BoardTrigger[], token: string): void {
    if (this.tryAbandonStart(cardKey, pings, token)) {
      this.scheduleStartRetry(cardKey, () => {
        this.notify();
      });
      return;
    }
    this.scheduleStartRetry(cardKey, () => {
      try {
        this.abandonStart(cardKey, pings, token);
      } catch (error) {
        this.noteError(error);
        if (isProcessCrash(error)) throw error;
      }
    });
  }

  private tryAbandonStart(cardKey: string, pings: BoardTrigger[], token: string): boolean {
    let busy = false;
    try {
      this.deps.store.releaseHold(cardKey, token);
    } catch (error) {
      if (isProcessCrash(error)) throw error;
      if (isBusyError(error)) busy = true;
      else throw error;
    }
    for (const ping of pings) {
      this.projector.reproject(cardKey, ping.meta.entryId);
    }
    return !busy;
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

  private async settle(session: LiveSession, prompt: string): Promise<void> {
    const signal = session.controller.signal;
    try {
      let outcome: JudgeOutcome;
      try {
        outcome = await this.deps.runner.run(
          {
            sessionId: session.sessionKey,
            cardId: session.cardKey,
            prompt,
            pingSeqs: session.pings.map((ping) => ping.meta.seq),
          },
          { signal },
        );
      } catch (error) {
        if (isProcessCrash(error)) throw error;
        outcome = {
          ok: false,
          reason: "error",
          detail: error instanceof Error ? error.message : String(error),
          sessionFile: null,
        };
      }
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
      const pingSeqs = session.pings.map((ping) => ping.meta.seq);
      const validation = validateMoves(outcome.moves, pingSeqs);
      if (!validation.ok) {
        if (now > session.deadlineAt) this.failSession(session, "timed out", "waiter timed out");
        else this.failSession(session, "invalid moves: " + validation.error, "waiter error");
        return;
      }
      const bySeq = new Map<number, BoardTrigger>();
      for (const ping of session.pings) bySeq.set(ping.meta.seq, ping);
      const dispositions: JudgeDisposition[] = outcome.moves.map((move) => {
        const ping = bySeq.get(move.to);
        if (ping === undefined) throw new Error("move for unknown ping");
        return {
          eventId: ping.id,
          thread: "board:" + session.cardKey,
          consumer: "judge",
          filtered: false,
          outcome: move.kind === "reply" ? "replied" : "escalated",
          outcomeEventId: null,
          ruleId: "judge-v1",
          policyVersion: 1,
          handbacks: [],
          at: now,
          meta: { judgmentId: session.sessionKey, tokens: outcome.tokens, sessionFile: outcome.sessionFile },
        };
      });
      const applied = await commitJudgment(
        { scheduler: this.deps.scheduler },
        {
          aborted: (): boolean => signal.aborted,
          applyAt: (commitAt: string): "applied" | "refused" =>
            this.deps.store.applyJudgment({
              dispositions,
              movesJson: JSON.stringify(outcome.moves),
              now: commitAt,
              sessionFile: outcome.sessionFile,
              sessionId: session.sessionKey,
              token: session.sessionKey,
              tokens: outcome.tokens,
              triggerIds: session.pings.map((ping) => ping.id),
            }),
          now: (): Date => this.deps.clock.now(),
        },
        FIRST_ATTEMPT,
      );
      if (applied === "applied") {
        session.phase = "posting";
        await this.postReplies(session.sessionKey, session.cardKey, outcome.moves, session.linesBySeq);
      } else if (this.deps.clock.now().toISOString() > session.deadlineAt) {
        this.failSession(session, "timed out", "waiter timed out");
      } else {
        this.deps.store.releaseHold(session.cardKey, session.sessionKey);
      }
    } catch (error) {
      this.noteError(error);
      if (isProcessCrash(error)) throw error;
      throw error;
    } finally {
      session.settled = true;
      this.releaseSlot(session);
    }
  }

  private replyText(move: JudgeMove, line: JudgeChatEntry): string {
    if (move.kind === "escalate") {
      return escalatedText({
        authorLogin: line.authorLogin,
        ownerLogin: this.deps.owner.login(),
        reason: move.reason,
        replyToId: line.replyToId,
      });
    }
    if (line.replyToId === null) {
      return move.text;
    }
    return `@${line.authorLogin} ${move.text}`;
  }

  private async postReplies(
    sessionKey: string,
    cardKey: string,
    moves: JudgeMove[],
    linesBySeq: Map<number, JudgeChatEntry>,
  ): Promise<void> {
    if (this.crash !== null) return;
    try {
      for (let index = 0; index < moves.length; index += 1) {
        const move = moves[index];
        if (move === undefined) continue;
        const line = linesBySeq.get(move.to);
        if (line === undefined) throw new Error("no chat line for ping " + String(move.to));
        const posted = this.deps.replies.post({
          id: waiterReplyId(sessionKey, index),
          cardId: cardKey,
          replyToId: line.replyToId ?? line.entryId,
          text: this.replyText(move, line),
        });
        if (posted === "archived") {
          this.deps.store.markPosted(sessionKey, "suppressed", this.deps.clock.now().toISOString());
          this.replyAttempts.delete(sessionKey);
          return;
        }
      }
      this.deps.store.markPosted(sessionKey, "posted", this.deps.clock.now().toISOString());
      this.replyAttempts.delete(sessionKey);
      for (const move of moves) {
        const line = linesBySeq.get(move.to);
        if (line !== undefined) this.projector.project(cardKey, line.entryId, { answer: "replied", reason: null });
      }
    } catch (error) {
      if (isProcessCrash(error)) {
        this.noteError(error);
        throw error;
      }
      if (this.stopped) return;
      const attempts = (this.replyAttempts.get(sessionKey) ?? 0) + 1;
      this.replyAttempts.set(sessionKey, attempts);
      const delay = retryDelay(attempts - 1);
      const generation = this.generation;
      let sleeping: Promise<void>;
      try {
        sleeping = this.deps.scheduler.sleep(delay);
      } catch (sleepError) {
        this.noteError(sleepError);
        return;
      }
      const task = sleeping
        .then(async () => {
          if (this.stopped || generation !== this.generation) return;
          await this.postReplies(sessionKey, cardKey, moves, linesBySeq);
        })
        .catch((sleepError: unknown) => {
          this.noteError(sleepError);
        });
      this.track(task);
    }
  }
}
