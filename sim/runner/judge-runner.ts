import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteCardStore } from "../../modules/cards/adapters.ts";
import { isCardId } from "../../modules/cards/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { SqliteChatStore } from "../../modules/chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../modules/chat/index.ts";
import type { ChatEntryId } from "../../modules/chat/index.ts";
import { userIdFromGithub } from "../../modules/identities/index.ts";
import type { Viewer } from "../../modules/identities/index.ts";
import { JudgeRouter, memoryChatPort, waiterReplyId } from "../../modules/judge/index.ts";
import type {
  JudgeInput,
  JudgeMove,
  JudgeOutcome,
  JudgeReadiness,
  JudgeRunner,
  JudgeStore,
} from "../../modules/judge/index.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { Deliverer, waiterPingId } from "../../modules/waiter/index.ts";
import { CrashError, CrashInjector } from "../faults/crash.ts";
import { VirtualClock } from "../world/clock.ts";
import { SeededIds, SeededRandom } from "../world/rng.ts";

const EMPTY_EXPIRED = 0;

export type JudgeBrokenGuard =
  | "no-hold"
  | "delete-judged"
  | "fresh-ids"
  | "append-entry"
  | "replied-at-commit"
  | "keep-judging"
  | "free-on-abort"
  | "ignore-deadline"
  | "apply-after-abort";

export interface JudgeViolation {
  seed: number;
  stepIndex: number;
  invariantId: string;
  action: string;
  detail: string;
}

export interface JudgeCoverage {
  crashPoints: Record<string, number>;
  busyBursts: number;
  midSessionPings: number;
  faults: Record<string, number>;
}

export interface JudgeModelState {
  up: boolean;
  awake: boolean;
  archived: boolean;
  arrived: boolean[];
  answer: string[];
  judgedEver: boolean[];
  judgedBy: number[];
  judgedTimes: number[];
  replies: number[];
  label: string[];
  hold: number;
  sessions: {
    id: number;
    pings: number[];
    status: string;
    live: boolean;
    late: boolean;
    expired: boolean;
    committedExpired: boolean;
    posted: boolean;
    suppressed: boolean;
  }[];
  replyDue: boolean;
  timerArmed: boolean;
  starts: number;
  crashes: number;
  retries: number;
  waiterLetters: number;
}

export interface JudgeTraceStep {
  action: string | null;
  state: JudgeModelState;
}

export interface JudgeSeedRun {
  seed: number;
  violations: JudgeViolation[];
  coverage: JudgeCoverage;
  trace: JudgeTraceStep[];
}

const CRASH_POINTS = [
  "after-hold",
  "after-session-start",
  "after-judgment-commit",
  "after-reply-post",
  "before-mark-posted",
];
const DEADLINE_MS = 300_000;
const ABORT_GRACE_MS = 10_000;
const CARD_RAW = "card-judge-sim-001";
const OWNER: Viewer = { user: { id: userIdFromGithub(1), githubId: 1, login: "owner" }, isOwner: true };

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}
function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("bad entry id");
  return raw;
}

let simRoot: string | null = null;

function judgeSimRoot(): string {
  simRoot ??= mkdtempSync(join(tmpdir(), "tkitchen-judge-sim-"));
  return simRoot;
}

const REMOVE_ATTEMPTS = 40;
const REMOVE_WAIT_MS = 250;
const REMOVE_RM_RETRIES = 20;
const REMOVE_RM_DELAY_MS = 100;
const REMOVE_FIRST_ATTEMPT = 0;
const REMOVE_ATTEMPT_STEP = 1;
const REMOVE_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

function removeSimDir(dir: string): void {
  let lastError: unknown = null;
  for (let attempt = REMOVE_FIRST_ATTEMPT; attempt < REMOVE_ATTEMPTS; attempt += REMOVE_ATTEMPT_STEP) {
    try {
      rmSync(dir, { force: true, maxRetries: REMOVE_RM_RETRIES, recursive: true, retryDelay: REMOVE_RM_DELAY_MS });
      return;
    } catch (error) {
      lastError = error;
    }
    Atomics.wait(REMOVE_WAIT_ARRAY, REMOVE_FIRST_ATTEMPT, REMOVE_FIRST_ATTEMPT, REMOVE_WAIT_MS);
  }
  throw lastError;
}

export function judgeSimRootEmpty(): boolean {
  if (simRoot === null || !existsSync(simRoot)) return true;
  if (readdirSync(simRoot).length > 0) return false;
  try {
    removeSimDir(simRoot);
  } catch {
    return false;
  }
  simRoot = null;
  return true;
}

export function judgeSeedsFromEnv(defaultCount = 300): number[] {
  const single = process.env["DST_SEED"];
  if (single !== undefined && single.trim() !== "") {
    const seed = Number.parseInt(single, 10);
    return [Number.isFinite(seed) ? seed : 1];
  }
  const raw = process.env["DST_SEEDS"];
  const count = raw === undefined ? defaultCount : Number.parseInt(raw, 10);
  const total = Number.isFinite(count) && count > 0 ? count : defaultCount;
  return Array.from({ length: total }, (_, i) => i + 1);
}

class ScriptedJudgeRunner implements JudgeRunner {
  active = 0;
  holdArmed = true;
  private releaseGate: (() => void) | null = null;
  private gate: Promise<void> | null = null;
  ready = true;
  checks = 0;
  fault: "error" | "no-decide" | "aborted" | null = null;
  readonly activeRuns = new Map<string, { card: string; signal: AbortSignal }>();
  check(): Promise<JudgeReadiness> {
    this.checks += 1;
    return Promise.resolve(
      this.ready ? { ready: true, model: "scripted", contextWindow: 1_000_000 } : { ready: false, reason: "offline" },
    );
  }
  async run(input: JudgeInput, { signal }: { signal: AbortSignal }): Promise<JudgeOutcome> {
    this.activeRuns.set(input.sessionId, { card: input.cardId, signal });
    this.active += 1;
    try {
      if (this.holdArmed) {
        this.gate ??= new Promise<void>((resolve) => {
          this.releaseGate = resolve;
        });
        await this.gate;
      }
      if (this.fault !== null) return { ok: false, reason: this.fault, detail: this.fault, sessionFile: null };
      const moves: JudgeMove[] = input.pingSeqs.map((seq) => ({
        kind: "reply",
        to: seq,
        text: "answer to " + String(seq),
      }));
      return { ok: true, moves, tokens: 3, sessionFile: null };
    } finally {
      this.active -= 1;
      this.activeRuns.delete(input.sessionId);
    }
  }
  release(): void {
    this.holdArmed = false;
    this.releaseGate?.();
    this.gate = null;
  }
  armHold(): void {
    this.holdArmed = true;
    this.gate = null;
    this.releaseGate = null;
  }
}

async function abortOutcome(signal: AbortSignal): Promise<JudgeOutcome> {
  const gate = Promise.withResolvers<JudgeOutcome>();
  const aborted: JudgeOutcome = {
    detail: "aborted",
    ok: false,
    reason: "aborted",
    sessionFile: null,
  };
  function onAbort(): void {
    gate.resolve(aborted);
  }
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return gate.promise;
}

interface PingRef {
  entryId: string;
  triggerId: string;
  seq: number;
}

export class JudgeWorld {
  readonly dir: string;
  private readonly boardPath: string;
  private readonly kitchenPath: string;
  readonly cardId: CardId = requireCardId(CARD_RAW);
  private cardStore: SqliteCardStore | null = null;
  private chatStore: SqliteChatStore | null = null;
  private kitchen: KitchenStore | null = null;
  private chat: ChatService | null = null;
  private deliverer: Deliverer | null = null;
  router: JudgeRouter | null = null;
  readonly clock = new VirtualClock();
  private readonly deadlines: { at: number; fire: () => void }[] = [];
  private readonly expired = new Set<string>();
  private readonly late = new Set<string>();
  private readonly sessionPings = new Map<string, string[]>();
  private retryCount = 0;
  private readonly ids = new SeededIds();
  readonly runner = new ScriptedJudgeRunner();
  readonly rng: SeededRandom;
  private injector: CrashInjector;
  crashArmed: boolean;
  crashed = false;
  busyOn = false;
  busySeen = false;
  traceMarkBusy = false;
  midSessionPing = false;
  readonly faultHits: Record<string, number> = {};
  readonly crashPointsHit: Record<string, number> = {};
  readonly pings: PingRef[] = [];
  private readonly judgedSeen = new Map<string, boolean>();
  private readonly judgedSession = new Map<string, string>();
  readonly violations: JudgeViolation[] = [];
  private stepIndex = 0;
  private freshCounter = 0;
  applyGate: Promise<void> | null = null;
  private applyRelease: (() => void) | null = null;
  markGate: Promise<void> | null = null;
  private markRelease: (() => void) | null = null;

  readonly seed: number;
  private readonly broken: JudgeBrokenGuard | null;

  constructor(seed: number, broken: JudgeBrokenGuard | null = null, crashLabel: string | null = null) {
    this.seed = seed;
    this.broken = broken;
    this.rng = new SeededRandom(seed);
    this.dir = mkdtempSync(join(judgeSimRoot(), "seed-" + String(seed) + "-"));
    this.boardPath = join(this.dir, "board.db");
    this.kitchenPath = join(this.dir, "kitchen.db");
    this.crashArmed = crashLabel !== null;
    this.injector = new CrashInjector({
      crashAtLabel: crashLabel,
      onCrash: () => {
        this.crashed = true;
        if (crashLabel !== null) this.crashPointsHit[crashLabel] = (this.crashPointsHit[crashLabel] ?? 0) + 1;
      },
    });
    this.openWorld();
    this.cardStore?.createCard({
      id: this.cardId,
      title: "Judge sim card",
      column: "todo",
      ownerId: OWNER.user.id,
      createdAt: this.clock.now().toISOString(),
      updatedAt: this.clock.now().toISOString(),
      archivedAt: null,
    });
  }

  private crossing(label: string): void {
    if (this.crashArmed) this.injector.crossing(label);
  }

  private wrapStore(inner: KitchenStore): JudgeStore {
    const world = this;
    const broken = this.broken;
    return {
      takeHold: (card, token, at) => {
        if (broken === "no-hold") return true;
        const held = inner.takeHold(card, token, at);
        if (held) world.crossing("after-hold");
        return held;
      },
      releaseHold: (card, token) => inner.releaseHold(card, token),
      startSession: (input) => {
        inner.startSession(input);
        this.sessionPings.set(input.id, input.triggerIds);
        world.crossing("after-session-start");
      },
      applyJudgment: (input) => {
        const deadline = world.expired.has(input.sessionId) && broken === "ignore-deadline";
        const outcome = inner.applyJudgment(
          deadline ? { ...input, now: new Date(Date.parse(input.now) - DEADLINE_MS).toISOString() } : input,
        );
        if (deadline && outcome === "applied") {
          const db = new DatabaseSync(world.kitchenPath);
          try {
            db.prepare("UPDATE judge_session SET ended_at = ? WHERE id = ?").run(
              world.clock.now().toISOString(),
              input.sessionId,
            );
          } finally {
            db.close();
          }
        }
        if (outcome === "applied" && broken === "replied-at-commit") {
          for (const row of inner.pingAnswers().filter((r) => r.sessionId === input.sessionId)) {
            world.chatStore?.setAnswer(row.entryId, "replied", null);
          }
        }
        if (outcome === "applied") world.crossing("after-judgment-commit");
        return outcome;
      },
      failSession: (input) => {
        inner.failSession(input);
        if (this.runner.activeRuns.has(input.sessionId)) this.late.add(input.sessionId);
      },
      markNotAnswered: (input) => inner.markNotAnswered(input),
      clearNotAnswered: (trigger) => inner.clearNotAnswered(trigger),
      eligiblePings: () => inner.eligiblePings(),
      lastSummary: (card) => inner.lastSummary(card),
      saveSummary: (input) => {
        inner.saveSummary(input);
      },
      unpostedSessions: () => inner.unpostedSessions(),
      markPosted: (session, posted, at) => {
        world.crossing("before-mark-posted");
        if (world.traceMarkBusy) {
          world.traceMarkBusy = false;
          throw new Error("SQLITE_BUSY: database is locked");
        }
        inner.markPosted(session, posted, at);
      },
      startsSince: (card, since) => inner.startsSince(card, since),
      pingAnswers: () => inner.pingAnswers(),
      recoverAtStart: (now) => {
        if (broken === "keep-judging") return;
        inner.recoverAtStart(now);
        if (broken === "delete-judged") {
          const db = new DatabaseSync(world.kitchenPath);
          try {
            db.prepare("DELETE FROM ping_answer WHERE state = 'judged'").run();
          } finally {
            db.close();
          }
        }
      },
      abandonRunning: (sessionIds, now) => inner.abandonRunning(sessionIds, now),
    };
  }

  private async judgeRun(signalFor: () => AbortSignal, running: Promise<JudgeOutcome>): Promise<JudgeOutcome> {
    if (this.broken === "free-on-abort") {
      return Promise.race([running, abortOutcome(signalFor())]);
    }
    return running;
  }

  private noteApplyAfterAbort(sessionKey: string, movesJson: string, aborted: boolean): void {
    if (this.broken !== "apply-after-abort" || !aborted || movesJson === "") {
      return;
    }
    const db = new DatabaseSync(this.kitchenPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      db.prepare("UPDATE judge_session SET status = 'applied', ended_at = ?, moves = ? WHERE id = ?").run(
        this.clock.now().toISOString(),
        movesJson,
        sessionKey,
      );
      db.prepare("UPDATE ping_answer SET state = 'judged' WHERE session_id = ?").run(sessionKey);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }

  private openWorld(): void {
    this.cardStore = new SqliteCardStore(this.boardPath);
    this.chatStore = new SqliteChatStore(this.boardPath);
    this.kitchen = new KitchenStore(this.kitchenPath, {}, () => {
      let at = this.clock.now().getTime();
      if (this.broken === "ignore-deadline") {
        at -= DEADLINE_MS;
      }
      return new Date(at).toISOString();
    });
    const kitchenRef = this.kitchen;
    const chatStoreRef = this.chatStore;
    const store = this.wrapStore(kitchenRef);
    this.router = new JudgeRouter({
      store,
      pingIdFor: (card, entry) => waiterPingId(requireCardId(card), entry),
      runner: {
        check: () => this.runner.check(),
        run: async (input, control) => {
          const outcome = await this.judgeRun(() => control.signal, this.runner.run(input, control));
          let movesJson = "";
          if (outcome.ok) {
            movesJson = JSON.stringify(outcome.moves);
          }
          this.noteApplyAfterAbort(input.sessionId, movesJson, control.signal.aborted);
          return outcome;
        },
      },
      labels: {
        setAnswer: (card, entry, answer, reason) => {
          void card;
          chatStoreRef.setAnswer(entry, answer, reason);
        },
      },
      replies: {
        post: (input) => {
          if (this.busyOn) {
            this.busySeen = true;
            throw new Error("SQLITE_BUSY: database is locked");
          }
          if (this.broken === "fresh-ids") {
            this.freshCounter += 1;
            const outcome = this.chat?.postWaiterEntry({
              id: requireEntryId("fresh-reply-" + String(this.freshCounter).padStart(4, "0")),
              cardId: this.cardId,
              replyToId: input.replyToId === null ? null : requireEntryId(input.replyToId),
              text: input.text,
            });
            this.crossing("after-reply-post");
            return outcome !== undefined && outcome.ok ? "posted" : "archived";
          }
          if (this.broken === "append-entry") {
            chatStoreRef.appendEntry({
              id: requireEntryId(input.id),
              cardId: this.cardId,
              orderSlip: "broken-" + input.id,
              replyToId: input.replyToId === null ? null : requireEntryId(input.replyToId),
              authorId: "waiter",
              authorLogin: "waiter",
              text: input.text,
              mentionsWaiter: true,
              createdAt: this.clock.now().toISOString(),
            });
            this.crossing("after-reply-post");
            return "posted";
          }
          const outcome = this.chat?.postWaiterEntry({
            id: requireEntryId(input.id),
            cardId: this.cardId,
            replyToId: input.replyToId === null ? null : requireEntryId(input.replyToId),
            text: input.text,
          });
          this.crossing("after-reply-post");
          return outcome !== undefined && outcome.ok ? "posted" : "archived";
        },
      },
      cards: {
        isLive: (card) => {
          const found = this.cardStore?.getCard(requireCardId(card));
          return found !== null && found !== undefined && found.archivedAt === null;
        },
      },
      chat: memoryChatPort((card) =>
        chatStoreRef.listEntriesAfter(requireCardId(card), 0).map((entry) => ({
          entryId: entry.id,
          seq: entry.seq,
          authorLogin: entry.authorLogin,
          at: entry.createdAt,
          replyToId: entry.replyToId,
          text: entry.text,
        })),
      ),
      owner: { login: () => "owner" },
      clock: {
        now: () => {
          if (this.broken === "ignore-deadline" && this.expired.size > EMPTY_EXPIRED) {
            return new Date(this.clock.nowMs() - DEADLINE_MS);
          }
          return this.clock.now();
        },
      },
      scheduler: {
        sleep: (ms) => {
          if (ms === DEADLINE_MS || (ms === ABORT_GRACE_MS && this.broken !== "free-on-abort")) {
            return new Promise((fire) => {
              this.deadlines.push({ at: this.clock.nowMs() + ms, fire });
            });
          }
          return this.clock.sleep(ms === ABORT_GRACE_MS && this.broken === "free-on-abort" ? 0 : ms);
        },
      },
      ids: this.ids,
      caps: { maxParallel: this.broken === "no-hold" ? 99 : 1, maxPerHour: 2, timeoutMs: DEADLINE_MS },
      guide: "Judge guide.",
    });
    this.deliverer = new Deliverer({
      mailbox: chatStoreRef,
      inbox: {
        insertTrigger: (trigger) => kitchenRef.insertEvent(trigger),
        hasTrigger: (key) => kitchenRef.hasEvent(key),
      },
      clock: this.clock,
      scheduler: this.clock,
      machine: "judge-sim",
      onChange: (_letter, status) => {
        if (status === "delivered") this.router?.notify();
      },
    });
    this.chat = new ChatService({
      store: chatStoreRef,
      cards: this.cardStore,
      clock: this.clock,
      ids: this.ids,
      mailbox: chatStoreRef,
      onWaiterLetter: () => this.deliverer?.wake(),
    });
  }

  private closeStores(): void {
    this.deliverer?.stop();
    this.cardStore?.close();
    this.chatStore?.close();
    this.kitchen?.close();
    this.cardStore = null;
    this.chatStore = null;
    this.kitchen = null;
  }

  cleanup(): void {
    this.closeStores();
    removeSimDir(this.dir);
  }

  async pumpOnce(): Promise<void> {
    if (this.clock.pendingCount() > 0) this.clock.pumpOne();
    await Promise.resolve();
  }

  async pumpSteps(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      if (this.clock.pendingCount() > 0) this.clock.pumpOne();
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  async pumpUntilSettled(): Promise<void> {
    for (let i = 0; i < 600; i += 1) {
      await this.pumpSteps(3);
      const slots = this.router?.sessionSlots().length ?? 0;
      if (slots === 0 && this.runner.active === 0 && this.clock.pendingCount() === 0) return;
      if (this.crashed) return;
    }
  }
  async recoverIfCrashed(): Promise<boolean> {
    if (!this.crashed) return false;
    this.crashed = false;
    this.crashArmed = false;
    this.closeStores();
    this.openWorld();
    await this.router?.start();
    this.deliverer?.wake();
    return true;
  }

  postPing(text: string): void {
    if (this.router !== null && (this.router.sessionSlots().length > 0 || this.runner.active > 0)) {
      this.midSessionPing = true;
    }
    const outcome = this.chat?.postEntry(OWNER, {
      cardId: this.cardId,
      text,
      replyToId: null,
      orderSlip: "sim-slip-" + String(this.pings.length + 1) + "-" + String(this.seed),
    });
    if (outcome === undefined || !outcome.ok) throw new Error("sim post failed");
    this.pings.push({
      entryId: outcome.entry.id,
      triggerId: waiterPingId(this.cardId, outcome.entry.id),
      seq: outcome.entry.seq,
    });
  }

  elapseDeadline(): void {
    this.clock.advance(DEADLINE_MS + 1);
    for (const key of this.runner.activeRuns.keys()) this.expired.add(key);
  }

  fireDeadlines(): void {
    for (const timer of this.deadlines.splice(0)) {
      if (timer.at <= this.clock.nowMs()) timer.fire();
      else this.deadlines.push(timer);
    }
  }

  async flush(): Promise<void> {
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
  }

  archive(): void {
    this.cardStore?.archiveCard(this.cardId, this.clock.now().toISOString());
    this.router?.cardArchived(this.cardId);
  }

  async retry(index: number): Promise<void> {
    const ping = this.pings[index];
    if (ping === undefined || (await this.router?.retry(this.cardId, ping.entryId)) !== "retried") {
      throw new Error("retry did not clear the ping");
    }
    this.retryCount += 1;
  }

  async restartAfterStop(capture?: (action: "boardCrashes" | "boardStarts") => void): Promise<void> {
    const stop = this.router?.stop();
    capture?.("boardCrashes");
    await this.pumpSteps(5);
    await stop;
    this.runner.release();
    await this.flush();
    this.closeStores();
    this.openWorld();
    const start = this.router?.start();
    capture?.("boardStarts");
    await start;
  }

  hit(fault: string, exercised: boolean): void {
    if (exercised) this.faultHits[fault] = (this.faultHits[fault] ?? 0) + 1;
    else this.violate("coverage", fault, "fault path did not reach expected state");
  }

  private violate(invariant: string, action: string, detail: string): void {
    if (this.violations.some((v) => v.invariantId === invariant && v.action === action && v.detail === detail)) return;
    this.violations.push({ seed: this.seed, stepIndex: this.stepIndex, invariantId: invariant, action, detail });
  }

  checkOracles(action: string, quiescent = false): void {
    this.stepIndex += 1;
    const board = new DatabaseSync(this.boardPath, { readOnly: true });
    const kitchenDb = new DatabaseSync(this.kitchenPath, { readOnly: true });
    try {
      const count = (db: DatabaseSync, sql: string, ...params: string[]): number => {
        const row = db.prepare(sql).get(...params);
        const value = row?.["n"];
        return typeof value === "number" ? value : 0;
      };
      const dispositionCounts = kitchenDb
        .prepare("SELECT event_id AS id, COUNT(*) AS n FROM disposition WHERE consumer = 'judge' GROUP BY event_id")
        .all();
      for (const row of dispositionCounts) {
        if (typeof row["n"] === "number" && row["n"] > 1) {
          this.violate(
            "INV-010",
            action,
            "trigger " + String(row["id"]) + " has " + String(row["n"]) + " judge dispositions",
          );
        }
      }
      const answers = kitchenDb.prepare("SELECT trigger_id AS id, state, session_id AS sid FROM ping_answer").all();
      const present = new Set<string>();
      for (const row of answers) {
        const id = String(row["id"]);
        present.add(id);
        if (row["state"] === "judged") {
          this.judgedSeen.set(id, true);
          const sid = typeof row["sid"] === "string" ? row["sid"] : "";
          const previous = this.judgedSession.get(id);
          if (previous !== undefined && previous !== sid) {
            this.violate("INV-010", action, "ping " + id + " judged by two sessions: " + previous + " and " + sid);
          }
          this.judgedSession.set(id, sid);
        }
        if (this.judgedSeen.get(id) === true && row["state"] !== "judged") {
          this.violate("INV-010", action, "judged ping " + id + " left judged: " + String(row["state"]));
        }
      }
      for (const id of this.judgedSeen.keys()) {
        if (!present.has(id)) this.violate("INV-010", action, "judged ping " + id + " lost its judged row");
      }
      const late = kitchenDb
        .prepare(`SELECT id FROM judge_session
        WHERE status = 'applied' AND (ended_at IS NULL OR ended_at > deadline_at)`)
        .all();
      const orphaned = kitchenDb
        .prepare(`SELECT p.trigger_id FROM ping_answer p
        LEFT JOIN judge_session s ON s.id = p.session_id
        WHERE p.state = 'judged' AND (s.status IS NOT 'applied' OR s.ended_at IS NULL OR s.ended_at > s.deadline_at)`)
        .all();
      if (late.length + orphaned.length > 0) this.violate("INV-015", action, "late judgment applied or linked");
      const slots = this.router?.sessionSlots() ?? [];
      const liveRuns = new Map(slots.map((slot) => [slot.sessionKey, slot.cardKey]));
      for (const [key, run] of this.runner.activeRuns) liveRuns.set(key, run.card);
      if (liveRuns.size > 1) this.violate("INV-011", action, "overlapping upstream runs");
      if (slots.length > 1) this.violate("INV-011", action, String(slots.length) + " live sessions on the host");
      const perCard = new Map<string, number>();
      for (const card of liveRuns.values()) perCard.set(card, (perCard.get(card) ?? 0) + 1);
      for (const [card, n] of perCard) {
        if (n > 1) this.violate("INV-011", action, String(n) + " live sessions on card " + card);
      }
      const sessions = kitchenDb.prepare("SELECT id, moves FROM judge_session WHERE moves IS NOT NULL").all();
      for (const session of sessions) {
        const moves: unknown = JSON.parse(String(session["moves"]));
        if (!Array.isArray(moves)) continue;
        moves.forEach((_move, index) => {
          const replyId = waiterReplyId(String(session["id"]), index);
          const n = count(board, "SELECT COUNT(*) AS n FROM messages WHERE id = ?", replyId);
          if (n > 1) this.violate("INV-012", action, "reply " + replyId + " posted " + String(n) + " times");
        });
      }
      for (const ping of this.pings) {
        const n = count(
          board,
          "SELECT COUNT(*) AS n FROM messages WHERE author_id = 'waiter' AND parent_id = ?",
          ping.entryId,
        );
        if (n > 1) this.violate("INV-012", action, "ping " + ping.entryId + " has " + String(n) + " waiter replies");
      }
      const letters = count(
        board,
        "SELECT COUNT(*) AS n FROM waiter_delivery w JOIN messages m ON m.id = w.entry_id WHERE m.author_id = 'waiter'",
      );
      if (letters > 0) this.violate("INV-013", action, String(letters) + " waiter entries have mailbox letters");
      const replied = board.prepare("SELECT entry_id AS id FROM waiter_delivery WHERE answer = 'replied'").all();
      for (const row of replied) {
        const entryId = String(row["id"]);
        const triggerId = waiterPingId(this.cardId, entryId);
        const judged = count(
          kitchenDb,
          "SELECT COUNT(*) AS n FROM ping_answer WHERE trigger_id = ? AND state = 'judged'",
          triggerId,
        );
        const reply = count(
          board,
          "SELECT COUNT(*) AS n FROM messages WHERE author_id = 'waiter' AND parent_id = ?",
          entryId,
        );
        if (judged === 0 || reply === 0) {
          this.violate("INV-014", action, "ping " + entryId + " labelled replied without judged answer or reply entry");
        }
      }
      if (quiescent && this.cardStore?.getCard(this.cardId)?.archivedAt === null) {
        for (const ping of this.pings) {
          const label = this.chatStoreLabel(ping.entryId);
          if (label !== "replied" && label !== "not_answered") {
            this.violate("PRG-003", action, "ping " + ping.entryId + " ended with label " + String(label));
          }
        }
      }
    } finally {
      board.close();
      kitchenDb.close();
    }
  }

  private chatStoreLabel(entryKey: string): string | null {
    return this.chatStore?.waiterLabel(entryKey)?.status ?? null;
  }

  modelState(flags: {
    awake: boolean;
    replyDue: boolean;
    timerArmed?: boolean;
    up?: boolean;
    crashes?: number;
  }): JudgeModelState {
    const board = new DatabaseSync(this.boardPath, { readOnly: true });
    const kitchenDb = new DatabaseSync(this.kitchenPath, { readOnly: true });
    try {
      const answerRows = kitchenDb.prepare("SELECT trigger_id AS id, state, session_id AS sid FROM ping_answer").all();
      const answerByTrigger = new Map<string, { state: string; sid: string | null }>();
      for (const row of answerRows) {
        answerByTrigger.set(String(row["id"]), {
          state: String(row["state"]),
          sid: typeof row["sid"] === "string" ? row["sid"] : null,
        });
      }
      const sessionRows = kitchenDb
        .prepare("SELECT id, status, post_result AS post FROM judge_session ORDER BY started_at, id")
        .all();
      const sessionIndex = new Map<string, number>();
      sessionRows.forEach((row, index) => sessionIndex.set(String(row["id"]), index));
      const holdRows = kitchenDb.prepare("SELECT token FROM judge_hold").all();
      const holdToken = holdRows.length > 0 ? String(holdRows[0]?.["token"]) : null;
      const sessions = sessionRows.map((row, index) => {
        const sid = String(row["id"]);
        const pingIndexes: number[] = [];
        for (const trigger of this.sessionPings.get(sid) ?? []) {
          const pingIndex = this.pings.findIndex((ping) => ping.triggerId === trigger);
          if (pingIndex >= 0) pingIndexes.push(pingIndex);
        }
        return {
          id: index,
          pings: pingIndexes.sort(),
          status: String(row["status"]),
          live: flags.up !== false && this.runner.activeRuns.has(sid),
          late: flags.up !== false && this.late.has(sid),
          expired: this.expired.has(sid),
          committedExpired: false,
          posted: row["post"] !== null && row["post"] !== undefined,
          suppressed: row["post"] === "suppressed",
        };
      });
      const answer: string[] = [];
      const label: string[] = [];
      const judgedEver: boolean[] = [];
      const judgedBy: number[] = [];
      const judgedTimes: number[] = [];
      const replies: number[] = [];
      const arrived: boolean[] = [];
      const slots = Math.max(2, this.pings.length);
      for (let slot = 0; slot < slots; slot += 1) {
        const ping = this.pings[slot];
        if (ping === undefined) {
          arrived.push(false);
          answer.push("none");
          label.push("none");
          judgedEver.push(false);
          judgedBy.push(-1);
          judgedTimes.push(0);
          replies.push(0);
          continue;
        }
        arrived.push(
          kitchenDb.prepare("SELECT COUNT(*) AS n FROM event WHERE id = ?").get(ping.triggerId)?.["n"] === 1,
        );
        const row = answerByTrigger.get(ping.triggerId);
        answer.push(row?.state ?? "none");
        const waiterLabel = board.prepare("SELECT answer FROM waiter_delivery WHERE entry_id = ?").get(ping.entryId)?.[
          "answer"
        ];
        label.push(typeof waiterLabel === "string" ? waiterLabel : "none");
        const dispositions = kitchenDb
          .prepare("SELECT COUNT(*) AS n FROM disposition WHERE consumer = 'judge' AND event_id = ?")
          .get(ping.triggerId)?.["n"];
        const times = typeof dispositions === "number" ? dispositions : 0;
        judgedTimes.push(times);
        judgedEver.push(times > 0 || row?.state === "judged");
        judgedBy.push(row?.state === "judged" && row.sid !== null ? (sessionIndex.get(row.sid) ?? -1) : -1);
        const replyCount = board
          .prepare("SELECT COUNT(*) AS n FROM messages WHERE author_id = 'waiter' AND parent_id = ?")
          .get(ping.entryId)?.["n"];
        replies.push(typeof replyCount === "number" ? replyCount : 0);
      }
      const letters = board
        .prepare(
          "SELECT COUNT(*) AS n FROM waiter_delivery w JOIN messages m ON m.id = w.entry_id WHERE m.author_id = 'waiter'",
        )
        .get()?.["n"];
      return {
        up: flags.up ?? true,
        awake: flags.awake,
        archived: this.cardStore?.getCard(this.cardId)?.archivedAt !== null,
        arrived,
        answer,
        judgedEver,
        judgedBy,
        judgedTimes,
        replies,
        label,
        hold: holdToken === null ? -1 : (sessionIndex.get(holdToken) ?? -1),
        sessions,
        replyDue: flags.replyDue,
        timerArmed: flags.timerArmed ?? false,
        starts: sessionRows.length,
        crashes: flags.crashes ?? 0,
        retries: this.retryCount,
        waiterLetters: typeof letters === "number" ? letters : 0,
      };
    } finally {
      board.close();
      kitchenDb.close();
    }
  }

  armApplyGate(): void {
    this.applyGate = new Promise<void>((resolve) => {
      this.applyRelease = resolve;
    });
  }
  releaseApplyGate(): void {
    this.applyRelease?.();
    this.applyGate = null;
  }
  armMarkGate(): void {
    this.markGate = new Promise<void>((resolve) => {
      this.markRelease = resolve;
    });
  }
  releaseMarkGate(): void {
    this.markRelease?.();
    this.markGate = null;
  }
}

async function runScenario(world: JudgeWorld, crashLabel: string | null): Promise<void> {
  await world.router?.start();
  world.postPing("@waiter first question");
  await world.pumpSteps(30);
  world.checkOracles("pingArrives0/routerStartsSession");
  world.postPing("@waiter second question");
  await world.pumpSteps(10);
  world.checkOracles("pingArrives1");
  if (world.seed % 3 === 0) world.busyOn = true;
  world.runner.release();
  await world.pumpSteps(40);
  world.checkOracles("judgeDecides/outbox");
  if (await world.recoverIfCrashed()) {
    world.checkOracles("boardStarts");
    world.runner.release();
  }
  world.busyOn = false;
  await world.pumpUntilSettled();
  if (await world.recoverIfCrashed()) {
    world.runner.release();
    await world.pumpUntilSettled();
  }
  world.checkOracles("quiescent", true);
  void crashLabel;
}

const FAULTS = [
  "error",
  "no-decide",
  "deadline",
  "before-timer",
  "cap-retry",
  "archive-before",
  "archive-during",
  "archive-after",
  "readiness-retry",
  "graceful-stop",
] as const;
type Fault = (typeof FAULTS)[number];

async function runFault(world: JudgeWorld, fault: Fault): Promise<void> {
  const state = (): JudgeModelState => world.modelState({ awake: false, replyDue: false });
  if (fault === "readiness-retry") world.runner.ready = false;
  world.postPing("@waiter first question");
  if (fault === "archive-before") world.archive();
  await world.router?.start();
  await world.pumpSteps(25);
  world.checkOracles("fault setup: " + fault);
  switch (fault) {
    case "error":
    case "no-decide": {
      world.runner.fault = fault;
      world.runner.release();
      await world.pumpUntilSettled();
      world.hit(fault, state().answer[0] === "not_answered");
      break;
    }
    case "deadline":
    case "before-timer": {
      world.elapseDeadline();
      world.checkOracles("deadlinePasses");
      if (fault === "deadline") {
        world.fireDeadlines();
        await world.flush();
        world.hit(
          fault,
          state().answer[0] === "not_answered" &&
            [...world.runner.activeRuns.values()].some((run) => run.signal.aborted),
        );
        world.checkOracles("deadlineFires");
        world.postPing("@waiter second question");
        await world.pumpSteps(20);
        world.checkOracles("second ping while aborted run is still upstream");
      }
      world.runner.release();
      await world.pumpUntilSettled();
      world.hit(fault === "deadline" ? "late-decide" : fault, state().answer[0] === "not_answered");
      if (fault === "before-timer") world.fireDeadlines();
      break;
    }
    case "cap-retry": {
      world.runner.fault = "no-decide";
      world.runner.release();
      await world.pumpUntilSettled();
      await world.retry(0);
      await world.pumpUntilSettled();
      await world.retry(0);
      await world.pumpUntilSettled();
      world.hit(fault, state().starts === 2 && state().answer[0] === "not_answered");
      break;
    }
    case "archive-before":
      world.hit(fault, state().arrived[0] === true && state().starts === 0 && state().label[0] === "none");
      break;
    case "archive-during":
      world.archive();
      world.hit(
        fault,
        state().sessions[0]?.status === "failed" &&
          [...world.runner.activeRuns.values()].some((run) => run.signal.aborted),
      );
      world.checkOracles("ownerArchivesCard while running");
      world.runner.release();
      await world.pumpUntilSettled();
      break;
    case "archive-after":
      world.busyOn = true;
      world.runner.release();
      await world.flush();
      world.checkOracles("judgeDecides before archive");
      world.archive();
      world.busyOn = false;
      await world.pumpUntilSettled();
      world.hit(fault, state().sessions[0]?.suppressed === true && state().replies[0] === 0);
      break;
    case "readiness-retry":
      world.runner.ready = true;
      await world.retry(0);
      world.runner.release();
      await world.pumpUntilSettled();
      world.hit(fault, world.runner.checks === 2 && state().answer[0] === "judged");
      break;
    case "graceful-stop":
      await world.restartAfterStop();
      await world.pumpUntilSettled();
      world.hit(fault, state().sessions[0]?.status === "failed" && state().answer[0] === "judged");
      break;
  }
  world.checkOracles("fault quiescence: " + fault, true);
}

export async function runJudgeSeed(seed: number): Promise<JudgeSeedRun> {
  const crashLabel = CRASH_POINTS[(seed - 1) % (CRASH_POINTS.length + 1)] ?? null;
  const label = crashLabel === undefined ? null : crashLabel;
  const world = new JudgeWorld(seed, null, label);
  try {
    await runScenario(world, label);
    const fault = FAULTS[(seed - 1) % FAULTS.length] ?? FAULTS[0];
    const faultWorld = new JudgeWorld(seed);
    try {
      await runFault(faultWorld, fault);
      world.violations.push(...faultWorld.violations);
      Object.assign(world.faultHits, faultWorld.faultHits);
    } finally {
      faultWorld.cleanup();
    }
    return {
      seed,
      violations: world.violations,
      coverage: {
        crashPoints: world.crashPointsHit,
        faults: world.faultHits,
        busyBursts: world.busySeen ? 1 : 0,
        midSessionPings: world.midSessionPing ? 1 : 0,
      },
      trace: [],
    };
  } finally {
    world.cleanup();
  }
}

export async function runBrokenJudgeSeed(seed: number, broken: JudgeBrokenGuard): Promise<JudgeSeedRun> {
  const effectiveCrash =
    broken === "delete-judged"
      ? "after-judgment-commit"
      : broken === "keep-judging"
        ? "after-session-start"
        : broken === "fresh-ids"
          ? "after-reply-post"
          : null;
  const world = new JudgeWorld(seed, broken, effectiveCrash);
  try {
    if (broken === "replied-at-commit") world.busyOn = true;
    if (broken === "ignore-deadline") await runFault(world, "before-timer");
    else if (broken === "free-on-abort" || broken === "apply-after-abort") await runFault(world, "deadline");
    else await runScenario(world, effectiveCrash);
    if (broken === "replied-at-commit") {
      world.checkOracles("outboxBusy", true);
    }
    return {
      seed,
      violations: world.violations,
      coverage: {
        crashPoints: world.crashPointsHit,
        faults: world.faultHits,
        busyBursts: world.busySeen ? 1 : 0,
        midSessionPings: world.midSessionPing ? 1 : 0,
      },
      trace: [],
    };
  } finally {
    world.cleanup();
  }
}

export function formatJudgeFailure(run: JudgeSeedRun): string {
  return run.violations
    .map(
      (v) =>
        "seed " +
        String(v.seed) +
        " step " +
        String(v.stepIndex) +
        " " +
        v.invariantId +
        " at " +
        v.action +
        ": " +
        v.detail,
    )
    .join("\n");
}

export { CRASH_POINTS, waiterReplyId };
