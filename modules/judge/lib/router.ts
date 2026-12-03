import { ProcessCrash } from "../../platform/index.ts";
import type { Clock, Ids, Scheduler } from "../../platform/index.ts";
import type { BoardTrigger, JudgeDisposition } from "../../triggers/index.ts";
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
  log?: (message: string) => void;
}

interface LiveSession {
  sessionKey: string;
  cardKey: string;
  token: string;
  pings: BoardTrigger[];
  linesBySeq: Map<number, JudgeChatEntry>;
}

const REPLY_DELAY_FIRST_MS = 1000;
const REPLY_DELAY_SECOND_MS = 2000;
const REPLY_DELAY_THIRD_MS = 4000;
const REPLY_DELAY_FOURTH_MS = 8000;
const REPLY_DELAYS_MS: readonly number[] = [
  REPLY_DELAY_FIRST_MS,
  REPLY_DELAY_SECOND_MS,
  REPLY_DELAY_THIRD_MS,
  REPLY_DELAY_FOURTH_MS,
];
const REPLY_STEADY_DELAY_MS = 30_000;
const HOUR_MS = 3_600_000;

function isProcessCrash(error: unknown): boolean {
  return error instanceof ProcessCrash;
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
  private readonly live = new Map<string, LiveSession>();
  private readonly pending = new Set<Promise<void>>();
  private readonly replyAttempts = new Map<string, number>();
  private readiness: JudgeReadiness | null = null;
  private drainScheduled = false;
  private draining = false;
  private drainAgain = false;
  private stopped = false;
  private generation = 0;
  private crash: ProcessCrash | null = null;

  constructor(deps: JudgeRouterDeps) {
    this.deps = deps;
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
    const now = this.deps.clock.now().toISOString();
    this.deps.store.recoverAtStart(now);
    this.rebuildLabels();
    this.readiness = await this.deps.runner.check();
    if (!this.readiness.ready) {
      this.deps.log?.("waiter: no judge on this host (" + this.readiness.reason + ")");
    }
    for (const session of this.deps.store.unpostedSessions()) {
      const moves = parseMoves(session.movesJson);
      if (moves === null) continue;
      await this.postReplies(session.id, session.cardId, moves, this.replayLines(session.id, session.cardId));
    }
    if (this.crash !== null) throw this.crash;
    await this.drain();
  }

  retry(cardKey: string, entryKey: string): Promise<"retried" | "not-retryable"> {
    void cardKey;
    void entryKey;
    return Promise.resolve("not-retryable");
  }

  cardArchived(cardKey: string): void {
    void cardKey;
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    return Promise.resolve();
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
    const task = sleeping
      .then(async () => {
        this.drainScheduled = false;
        if (this.stopped || generation !== this.generation) return;
        await this.drain();
      })
      .catch((error: unknown) => {
        this.drainScheduled = false;
        this.noteError(error);
      });
    this.track(task);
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
      answered.add(row.triggerId);
      if (row.state === "judged") {
        this.deps.labels.setAnswer(row.cardId, row.entryId, row.posted ? "replied" : "thinking", null);
      } else if (row.state === "not_answered") {
        this.deps.labels.setAnswer(row.cardId, row.entryId, "not_answered", row.reason);
      } else {
        this.deps.labels.setAnswer(row.cardId, row.entryId, "thinking", null);
      }
    }
    for (const ping of this.deps.store.eligiblePings()) {
      if (!answered.has(ping.id)) {
        this.deps.labels.setAnswer(ping.meta.cardId, ping.meta.entryId, null, null);
      }
    }
  }

  private replayLines(sessionKey: string, cardKey: string): Map<number, JudgeChatEntry> {
    const lines = this.deps.chat.lines(cardKey);
    const bySeq = new Map<number, JudgeChatEntry>();
    for (const line of lines) bySeq.set(line.seq, line);
    void sessionKey;
    return bySeq;
  }

  private async ensureReadiness(): Promise<JudgeReadiness> {
    if (this.readiness === null) {
      this.readiness = await this.deps.runner.check();
      if (!this.readiness.ready) {
        this.deps.log?.("waiter: no judge on this host (" + this.readiness.reason + ")");
      }
    }
    return this.readiness;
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
        this.deps.labels.setAnswer(cardKey, ping.meta.entryId, "not_answered", reason);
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
    const readiness = await this.ensureReadiness();
    if (this.stopped) return;
    const eligible = this.deps.store.eligiblePings();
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
      if (!this.deps.cards.isLive(cardKey)) continue;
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
      if (!this.deps.store.takeHold(cardKey, token, startedAt)) continue;
      const deadlineAt = new Date(now.getTime() + this.deps.caps.timeoutMs).toISOString();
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
        if (!isProcessCrash(error)) this.abandonStart(cardKey, pings, token);
        throw error;
      }
      const linesBySeq = new Map<number, JudgeChatEntry>();
      for (const line of pingLines) linesBySeq.set(line.seq, line);
      const session: LiveSession = { sessionKey: token, cardKey, token, pings, linesBySeq };
      this.live.set(token, session);
      const controller = new AbortController();
      const task = this.settle(session, built.prompt, controller.signal);
      this.track(task);
    }
  }

  private writeThinking(cardKey: string, pings: BoardTrigger[]): void {
    for (const ping of pings) {
      this.deps.labels.setAnswer(cardKey, ping.meta.entryId, "thinking", null);
    }
  }

  private abandonStart(cardKey: string, pings: BoardTrigger[], token: string): void {
    this.deps.store.releaseHold(cardKey, token);
    for (const ping of pings) {
      try {
        this.deps.labels.setAnswer(cardKey, ping.meta.entryId, null, null);
      } catch (error) {
        if (isProcessCrash(error)) throw error;
      }
    }
  }

  private async settle(session: LiveSession, prompt: string, signal: AbortSignal): Promise<void> {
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
      const now = this.deps.clock.now().toISOString();
      if (!outcome.ok) {
        const reason = outcome.reason === "no-decide" ? "waiter gave no answer" : "waiter error";
        this.deps.store.failSession({
          sessionId: session.sessionKey,
          token: session.token,
          failure: outcome.detail,
          reason,
          endedAt: now,
        });
        for (const ping of session.pings) {
          this.deps.labels.setAnswer(session.cardKey, ping.meta.entryId, "not_answered", reason);
        }
        return;
      }
      const pingSeqs = session.pings.map((ping) => ping.meta.seq);
      const validation = validateMoves(outcome.moves, pingSeqs);
      if (!validation.ok) {
        this.deps.store.failSession({
          sessionId: session.sessionKey,
          token: session.token,
          failure: "invalid moves: " + validation.error,
          reason: "waiter error",
          endedAt: now,
        });
        for (const ping of session.pings) {
          this.deps.labels.setAnswer(session.cardKey, ping.meta.entryId, "not_answered", "waiter error");
        }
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
      const applied = this.deps.store.applyJudgment({
        sessionId: session.sessionKey,
        token: session.token,
        movesJson: JSON.stringify(outcome.moves),
        triggerIds: session.pings.map((ping) => ping.id),
        dispositions,
        tokens: outcome.tokens,
        sessionFile: outcome.sessionFile,
        now,
      });
      if (applied === "applied") {
        await this.postReplies(session.sessionKey, session.cardKey, outcome.moves, session.linesBySeq);
      } else {
        this.deps.store.releaseHold(session.cardKey, session.token);
      }
    } catch (error) {
      this.noteError(error);
      if (isProcessCrash(error)) throw error;
      throw error;
    } finally {
      this.live.delete(session.sessionKey);
      if (!this.stopped && this.crash === null) this.notify();
    }
  }

  private replyText(move: JudgeMove, line: JudgeChatEntry): string {
    if (move.kind === "escalate") {
      const login = this.deps.owner.login();
      return login === null ? "Host owner: " + move.reason : "@" + login + " " + move.reason;
    }
    return line.replyToId === null ? move.text : "@" + line.authorLogin + " " + move.text;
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
        if (line !== undefined) this.deps.labels.setAnswer(cardKey, line.entryId, "replied", null);
      }
    } catch (error) {
      if (isProcessCrash(error)) {
        this.noteError(error);
        throw error;
      }
      if (this.stopped) return;
      const attempts = (this.replyAttempts.get(sessionKey) ?? 0) + 1;
      this.replyAttempts.set(sessionKey, attempts);
      const delay = REPLY_DELAYS_MS[attempts - 1] ?? REPLY_STEADY_DELAY_MS;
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
