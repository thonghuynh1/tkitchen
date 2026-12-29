import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteCardStore } from "../../modules/cards/adapters.ts";
import { isCardId, isInviteToken } from "../../modules/cards/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { SqliteChatStore } from "../../modules/chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../modules/chat/index.ts";
import { userIdFromGithub } from "../../modules/identities/index.ts";
import type { Viewer } from "../../modules/identities/index.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { InMemoryLiveHub } from "../../modules/live/index.ts";
import { Deliverer, waiterLabelOf, waiterPingId } from "../../modules/waiter/index.ts";
import type { WaiterLabel } from "../../modules/waiter/index.ts";
import { SimStreamClient } from "../doubles/sim-board-stores.ts";
import type { WaiterMailbox } from "../../modules/waiter/index.ts";
import { CrashError } from "../faults/crash.ts";
import { FaultyKitchenInbox, ignoreOrderSlip, SecondTxChatStore } from "../faults/kitchen-faults.ts";
import { VirtualClock } from "../world/clock.ts";
import { SeededIds, SeededRandom } from "../world/rng.ts";

const RM_MAX_RETRIES = 20;
const RM_RETRY_DELAY_MS = 100;

export type WaiterBrokenGuard =
  | "random-id"
  | "second-tx"
  | "mark-first"
  | "no-wake"
  | "ignore-slip"
  | "skip-giveup-check"
  | "drop-failed-frame";

export interface WaiterViolation {
  seed: number;
  stepIndex: number;
  invariantId: string;
  action: string;
  detail: string;
}

export interface WaiterModelState {
  entries: number;
  resends: number;
  entry: string;
  letter: string;
  triggerRows: number;
  boardUp: boolean;
  awake: boolean;
  inserted: boolean;
  kitchenLocked: boolean;
  crashes: number;
  attempts: number;
  retries: number;
  locks: number;
}

export interface WaiterTraceStep {
  action: string | null;
  state: WaiterModelState;
}

export interface WaiterCoverage {
  gaveUp: boolean;
  retryDelivered: boolean;
  crashInserted: boolean;
}

export interface LetterSnapshot {
  status: string;
  attempts: number;
  triggerRows: number;
}

export interface WaiterSeedRun {
  seed: number;
  violations: WaiterViolation[];
  trace: WaiterTraceStep[];
  delivered: boolean;
  coverage: WaiterCoverage;
}

let simRoot: string | null = null;

function waiterSimRoot(): string {
  simRoot ??= mkdtempSync(join(tmpdir(), "tkitchen-waiter-sim-"));
  return simRoot;
}

const OWNER: Viewer = {
  user: { id: userIdFromGithub(1), githubId: 1, login: "owner" },
  isOwner: true,
};
const ALICE_ID = userIdFromGithub(2);
const STRANGER_ID = userIdFromGithub(99);
const CARD_RAW = "card-waiter-sim1";
const ORDER_SLIP = "waiter-sim-send";

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}

interface LetterRow {
  status: string;
  attempts: number;
}

class WaiterWorld {
  readonly dir: string;
  private readonly boardPath: string;
  private readonly kitchenPath: string;
  private cardStore: SqliteCardStore | null = null;
  private chatStore: SqliteChatStore | null = null;
  private kitchen: KitchenStore | null = null;
  private oracle: DatabaseSync | null = null;
  private readonly ids = new SeededIds();
  private clock = new VirtualClock();
  private faulty!: FaultyKitchenInbox;
  private deliverer: Deliverer | null = null;
  private chat: ChatService | null = null;
  entryId: string | null = null;
  resends = 0;
  crashes = 0;
  locks = 0;
  observedRequeue: LetterSnapshot | null = null;
  observedInsert: LetterSnapshot | null = null;
  observedMark: LetterSnapshot | null = null;
  readonly liveHub = new InMemoryLiveHub();
  readonly memberClient = new SimStreamClient();
  readonly removedClient = new SimStreamClient();
  readonly strangerClient = new SimStreamClient();
  private retried = false;
  private coverageGaveUp = false;
  private coverageRetryDelivered = false;
  private coverageCrashInserted = false;

  readonly seed: number;
  private readonly broken: WaiterBrokenGuard | null;
  private readonly maxTries: number;

  constructor(seed: number, broken: WaiterBrokenGuard | null, maxTries = 5) {
    this.seed = seed;
    this.broken = broken;
    this.maxTries = maxTries;
    this.dir = mkdtempSync(join(waiterSimRoot(), "seed-" + String(seed) + "-"));
    this.boardPath = join(this.dir, "board.db");
    this.kitchenPath = join(this.dir, "kitchen.db");
    this.openStores();
    this.seedCard();
    this.registerStreams();
  }

  private registerStreams(): void {
    const cardId = requireCardId(CARD_RAW);
    const tokenRaw = "waitersiminvitetoken123";
    if (!isInviteToken(tokenRaw)) throw new Error("bad invite token");
    this.cardStore?.createInvite({
      token: tokenRaw,
      cardId,
      createdAt: "2026-01-01T00:00:00.000Z",
      revokedAt: null,
    });
    this.cardStore?.redeemInvite(tokenRaw, ALICE_ID, "2026-01-01T00:01:00.000Z");
    for (const [userId, client] of [
      [OWNER.user.id, this.memberClient],
      [ALICE_ID, this.removedClient],
      [STRANGER_ID, this.strangerClient],
    ] as const) {
      client.attachUnregister(this.liveHub.register(userId, client));
    }
    this.cardStore?.removeMemberAndRevokeInvite(cardId, ALICE_ID, "2026-01-01T00:02:00.000Z");
    this.liveHub.revokeCardAccess(cardId, [ALICE_ID]);
  }

  broadcastWaiterStatus(entryKey: string, cardKey: CardId, label: WaiterLabel): void {
    this.liveHub.broadcast(this.cardStore?.listMemberIds(cardKey) ?? [], "waiter_status", {
      cardId: cardKey,
      entryId: entryKey,
      status: label.status,
      ...(label.reason === undefined ? {} : { reason: label.reason }),
      rev: label.rev,
    });
  }

  private openStores(): void {
    this.cardStore = new SqliteCardStore(this.boardPath);
    this.chatStore = new SqliteChatStore(this.boardPath);
    this.kitchen = new KitchenStore(this.kitchenPath);
    this.oracle = new DatabaseSync(this.boardPath);
    this.clock = new VirtualClock();
    const kitchenRef = this.kitchen;
    this.faulty = new FaultyKitchenInbox({
      insertTrigger: (trigger) => kitchenRef.insertEvent(trigger),
      hasTrigger: (key) => kitchenRef.hasEvent(key),
    });
    if (this.broken === "mark-first" && this.chatStore !== null) this.faulty.markFirstMailbox = this.chatStore;
    if (this.broken === "skip-giveup-check") this.faulty.lieHasTrigger = true;
    this.faulty.afterInsert = (): void => {
      this.observedInsert = this.letterSnapshot();
    };
    const chatStoreRef = this.chatStore;
    const tracingMailbox: WaiterMailbox = {
      dueLetters: (now) => chatStoreRef.dueLetters(now),
      nextPendingDueAt: () => chatStoreRef.nextPendingDueAt(),
      markDelivered: (key, at) => chatStoreRef.markDelivered(key, at),
      recordFailure: (key, attempts, dueAt) => chatStoreRef.recordFailure(key, attempts, dueAt),
      markFailed: (key) => chatStoreRef.markFailed(key),
      requeue: (key, now) => {
        const outcome = chatStoreRef.requeue(key, now);
        if (outcome === "requeued") this.observedRequeue = this.letterSnapshot();
        return outcome;
      },
    };
    this.deliverer = new Deliverer({
      mailbox: tracingMailbox,
      inbox: this.faulty,
      clock: this.clock,
      scheduler: this.clock,
      machine: "sim-machine",
      backoffMs: [1000, 2000, 4000, 8000],
      maxTries: this.maxTries,
      onChange: (letter, status) => {
        if (status === "delivered") this.observedMark = this.letterSnapshot();
        if (status !== "delivered" && status !== "failed") return;
        if (this.broken === "drop-failed-frame" && status === "failed") return;
        const label = this.chatStore?.waiterLabel(letter.entryId) ?? waiterLabelOf(status, null, null, 0);
        this.broadcastWaiterStatus(letter.entryId, letter.cardId, label);
      },
    });
    const store =
      this.broken === "second-tx"
        ? new SecondTxChatStore(
            this.chatStore,
            this.boardPath,
            new CrashError("simulated crash between entry and letter"),
          )
        : this.chatStore;
    this.chat = new ChatService({
      store: this.broken === "ignore-slip" ? ignoreOrderSlip(store) : store,
      cards: this.cardStore,
      clock: this.clock,
      ids: this.ids,
      onWaiterLetter: () => {
        this.deliverer?.wake();
      },
      mailbox: tracingMailbox,
    });
  }

  private seedCard(): void {
    this.cardStore?.createCard({
      id: requireCardId(CARD_RAW),
      title: "Sim card",
      column: "todo",
      ownerId: OWNER.user.id,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    });
  }

  private closeStores(): void {
    this.oracle?.close();
    this.kitchen?.close();
    this.chatStore?.close();
    this.cardStore?.close();
    this.oracle = null;
    this.kitchen = null;
    this.chatStore = null;
    this.cardStore = null;
    this.deliverer = null;
    this.chat = null;
  }

  crashRestart(wake: boolean): void {
    const locked = this.faulty.locked;
    this.closeStores();
    this.crashes += 1;
    this.openStores();
    this.faulty.locked = locked;
    if (this.broken === "mark-first" && this.chatStore !== null) this.faulty.markFirstMailbox = this.chatStore;
    if (wake && this.broken !== "no-wake") this.deliverer?.wake();
  }

  setLocked(locked: boolean): void {
    if (locked && !this.faulty.locked) this.locks += 1;
    this.faulty.locked = locked;
  }

  get locked(): boolean {
    return this.faulty.locked;
  }

  armCrashAfterInsert(): void {
    this.faulty.crashAfterInsert = true;
  }
  armRandomId(): void {
    this.faulty.randomId = true;
    this.faulty.crashAfterInsert = true;
  }
  get crashPending(): boolean {
    return this.faulty.crashed;
  }
  clearCrashPending(): void {
    this.faulty.crashed = false;
  }

  postWaiter(): void {
    if (this.chat === null) throw new Error("chat not open");
    const outcome = this.chat.postEntry(
      OWNER,
      {
        cardId: requireCardId(CARD_RAW),
        text: "@waiter sim ping",
        replyToId: null,
        orderSlip: ORDER_SLIP,
      },
      (entry) => {
        this.liveHub.broadcast(this.cardStore?.listMemberIds(entry.cardId) ?? [], "message_created", {
          message: {
            id: entry.id,
            cardId: entry.cardId,
            seq: entry.seq,
            waiter: entry.waiter,
          },
        });
      },
    );
    if (outcome.ok) this.entryId ??= outcome.entry.id;
  }

  browserResendsPost(): void {
    this.resends += 1;
    this.postWaiter();
  }

  entryCount(): number {
    const count = this.oracle?.prepare("SELECT count(*) AS total FROM messages WHERE card_id = ?").get(CARD_RAW)?.[
      "total"
    ];
    if (typeof count !== "number") throw new Error("message count unavailable");
    return count;
  }

  orderSlipCount(): number {
    const count = this.oracle
      ?.prepare("SELECT count(*) AS total FROM messages WHERE card_id = ? AND author_id = ? AND order_slip = ?")
      .get(CARD_RAW, OWNER.user.id, ORDER_SLIP)?.["total"];
    if (typeof count !== "number") throw new Error("Order slip count unavailable");
    return count;
  }

  wake(): void {
    this.deliverer?.wake();
  }

  memberRetry(): void {
    if (this.chat === null || this.entryId === null) return;
    const entryKey = this.entryId;
    const outcome = this.chat.retryWaiter(OWNER, { cardId: requireCardId(CARD_RAW), entryId: entryKey }, (label) => {
      if (label !== null) this.broadcastWaiterStatus(entryKey, requireCardId(CARD_RAW), label);
    });
    if (outcome.ok) this.retried = true;
  }

  letterSnapshot(): LetterSnapshot {
    const row = this.letterRow();
    return { status: row?.status ?? "none", attempts: row?.attempts ?? 0, triggerRows: this.triggersForSend() };
  }

  observeCoverage(): void {
    const row = this.letterRow();
    if (row?.status === "failed") this.coverageGaveUp = true;
    if (this.retried && row?.status === "delivered") this.coverageRetryDelivered = true;
    if (this.crashPending && this.hasPing()) this.coverageCrashInserted = true;
  }

  coverage(): WaiterCoverage {
    return {
      gaveUp: this.coverageGaveUp,
      retryDelivered: this.coverageRetryDelivered,
      crashInserted: this.coverageCrashInserted,
    };
  }

  discoverEntryId(): void {
    if (this.oracle === null || this.entryId !== null) return;
    const row = this.oracle.prepare("SELECT id FROM messages ORDER BY seq ASC LIMIT 1").get();
    const id = row?.["id"];
    if (typeof id === "string") this.entryId = id;
  }

  postDirectForTrace(): void {
    if (this.chatStore === null) throw new Error("chat store not open");
    const rawId = "entry-trace-0001";
    if (!isChatEntryId(rawId)) throw new Error("bad entry id");
    const saved = this.chatStore.appendEntry({
      id: rawId,
      cardId: requireCardId(CARD_RAW),
      replyToId: null,
      orderSlip: ORDER_SLIP,
      authorId: OWNER.user.id,
      authorLogin: "owner",
      text: "@waiter sim ping",
      mentionsWaiter: true,
      createdAt: this.clock.now().toISOString(),
    });
    this.entryId = saved.id;
  }

  async pump(limit = 5): Promise<void> {
    for (let i = 0; i < limit; i += 1) {
      if (!this.clock.pumpOne()) return;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
  }

  advance(ms: number): void {
    this.clock.advance(ms);
  }

  letterRow(): LetterRow | null {
    if (this.oracle === null || this.entryId === null) return null;
    const row = this.oracle
      .prepare("SELECT status, attempts FROM waiter_delivery WHERE entry_id = ?")
      .get(this.entryId);
    if (row === undefined) return null;
    const status = row["status"];
    const attempts = row["attempts"];
    return {
      status: typeof status === "string" ? status : "?",
      attempts: typeof attempts === "number" ? attempts : 0,
    };
  }

  entryExists(): boolean {
    if (this.oracle === null || this.entryId === null) return false;
    return this.oracle.prepare("SELECT id FROM messages WHERE id = ?").get(this.entryId) !== undefined;
  }

  triggersForSend(): number {
    if (this.kitchen === null || this.entryId === null) return 0;
    return this.kitchen.listTriggers({ source: "board" }).length;
  }

  hasPing(): boolean {
    if (this.kitchen === null || this.entryId === null) return false;
    return this.kitchen.hasEvent(waiterPingId(requireCardId(CARD_RAW), this.entryId));
  }

  async drain(): Promise<void> {
    this.setLocked(false);
    for (let i = 0; i < 40; i += 1) {
      if (this.crashPending) {
        this.clearCrashPending();
        this.crashRestart(true);
      }
      if (this.letterRow()?.status === "failed") this.memberRetry();
      await this.pump(10);
      if (this.letterRow()?.status === "delivered") return;
      this.advance(10_000);
    }
  }

  lastMemberWaiterStatus(): string | null {
    if (this.entryId === null) return null;
    const seen = this.memberClient.waiterStatuses.filter((item) => item.entryId === this.entryId);
    return seen[seen.length - 1]?.status ?? null;
  }

  cleanup(): void {
    this.liveHub.closeAll();
    this.closeStores();
    rmSync(this.dir, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
  }
}

function checkOracles(
  world: WaiterWorld,
  seed: number,
  stepIndex: number,
  action: string,
  violations: WaiterViolation[],
): void {
  const push = (invariant: string, detail: string): void => {
    violations.push({ seed, stepIndex, invariantId: invariant, action, detail });
  };
  const entries = world.entryCount();
  const matching = world.orderSlipCount();
  if (entries > 1 || matching > 1)
    push("INV-008", "entries for one Send=" + String(entries) + ", matching slip=" + String(matching));
  if (world.triggersForSend() > 1) push("INV-005", "triggers for one Send=" + String(world.triggersForSend()));
  if (world.entryExists() && world.letterRow() === null) push("INV-006", "saved entry has no waiter letter");
  if (world.letterRow()?.status === "delivered" && !world.hasPing())
    push("INV-007", "delivered letter has no kitchen Trigger");
  if (world.letterRow()?.status === "failed" && world.hasPing()) push("INV-009", "failed letter has a kitchen Trigger");
  const letterStatus = world.letterRow()?.status;
  if (world.entryExists() && letterStatus !== undefined && letterStatus !== null) {
    const expected =
      letterStatus === "pending" ? "sending" : letterStatus === "delivered" ? "received" : "not_delivered";
    const last = world.lastMemberWaiterStatus();
    if (last !== expected) push("D25", "member last waiter status=" + String(last) + ", letter=" + expected);
  }
  if (world.removedClient.waiterStatuses.length > 0) push("INV-003", "removed member received waiter_status");
  if (world.strangerClient.waiterStatuses.length > 0) push("INV-003", "stranger received waiter_status");
}

export async function runWaiterSeed(seed: number): Promise<WaiterSeedRun> {
  const world = new WaiterWorld(seed, null);
  const violations: WaiterViolation[] = [];
  let step = 0;
  const check = (action: string): void => {
    step += 1;
    world.observeCoverage();
    checkOracles(world, seed, step, action, violations);
  };
  try {
    const rng = new SeededRandom(seed);
    if (rng.next() < 0.5) {
      world.setLocked(true);
      check("kitchenLocks");
    }
    if (rng.next() < 0.4) world.armCrashAfterInsert();
    world.postWaiter();
    check("memberPostsWaiter");
    if (world.crashPending) {
      world.clearCrashPending();
      world.crashRestart(true);
      check("boardCrashes/boardStarts");
    }
    const steps = 8 + rng.nextInt(6);
    for (let i = 0; i < steps; i += 1) {
      const pick = rng.next();
      if (pick < 0.3) {
        world.setLocked(false);
        check("kitchenUnlocks");
      } else if (pick < 0.5) {
        world.setLocked(true);
        check("kitchenLocks");
      } else if (pick < 0.7) {
        world.crashRestart(true);
        check("boardCrashes/boardStarts");
      } else if (pick < 0.85) {
        world.wake();
        check("deliverAttempt");
        if (world.crashPending) {
          world.clearCrashPending();
          world.crashRestart(true);
          check("boardCrashes/boardStarts");
        }
      } else if (pick < 0.92) {
        world.browserResendsPost();
        check("browserResendsPost");
      } else if (pick < 0.97) {
        world.memberRetry();
        check("memberRetries");
      } else {
        await world.pump(3);
        check("schedulerPump");
      }
    }
    await world.drain();
    check("drain");
    if (world.letterRow()?.status === "pending") {
      violations.push({
        seed,
        stepIndex: step,
        invariantId: "PRG-002",
        action: "drain",
        detail: "letter still pending after faults stopped and scheduler drained",
      });
    }
    return {
      seed,
      violations,
      trace: [],
      delivered: world.letterRow()?.status === "delivered",
      coverage: world.coverage(),
    };
  } finally {
    world.cleanup();
  }
}

export async function runBrokenWaiterSeed(seed: number, broken: WaiterBrokenGuard): Promise<WaiterSeedRun> {
  const world = new WaiterWorld(seed, broken);
  const violations: WaiterViolation[] = [];
  let step = 0;
  const check = (action: string): void => {
    step += 1;
    world.observeCoverage();
    checkOracles(world, seed, step, action, violations);
  };
  try {
    if (broken === "random-id") {
      world.armRandomId();
      world.postWaiter();
      check("memberPostsWaiter");
      world.crashRestart(true);
      check("boardCrashes/boardStarts");
      await world.drain();
      check("drain");
    } else if (broken === "second-tx") {
      try {
        world.postWaiter();
      } catch {
        void 0;
      }
      world.discoverEntryId();
      check("memberPostsWaiter");
      world.crashRestart(false);
      check("boardCrashes/boardStarts");
    } else if (broken === "skip-giveup-check") {
      world.armCrashAfterInsert();
      world.postWaiter();
      check("memberPostsWaiter");
      if (world.crashPending) {
        world.clearCrashPending();
        world.crashRestart(false);
        check("boardCrashes/boardStarts");
      }
      world.setLocked(true);
      for (let i = 0; i < 16 && world.letterRow()?.status !== "failed"; i += 1) {
        world.wake();
        await world.pump(3);
        world.advance(10_000);
      }
      check("deliverFails-giveup-without-read");
    } else if (broken === "drop-failed-frame") {
      world.setLocked(true);
      world.postWaiter();
      check("memberPostsWaiter");
      for (let i = 0; i < 16 && world.letterRow()?.status !== "failed"; i += 1) {
        world.wake();
        await world.pump(3);
        world.advance(10_000);
      }
      check("deliverFails-frame-dropped");
    } else if (broken === "mark-first") {
      world.postWaiter();
      check("memberPostsWaiter");
    } else if (broken === "ignore-slip") {
      world.postWaiter();
      check("memberPostsWaiter");
      world.browserResendsPost();
      check("browserResendsPost");
      world.browserResendsPost();
      check("browserResendsPost");
    } else {
      world.setLocked(true);
      world.postWaiter();
      check("memberPostsWaiter");
      world.crashRestart(true);
      check("boardStarts-without-wake");
      await world.pump(3);
      world.advance(60_000);
      if (world.letterRow()?.status === "pending") {
        violations.push({
          seed,
          stepIndex: step,
          invariantId: "PRG-002",
          action: "no-wake",
          detail: "letter still pending after restart without wake",
        });
      }
      check("restartWithoutWake");
    }
    return {
      seed,
      violations,
      trace: [],
      delivered: world.letterRow()?.status === "delivered",
      coverage: world.coverage(),
    };
  } finally {
    world.cleanup();
  }
}

export async function runWaiterTraceScenario(traceSeed = 7): Promise<WaiterTraceStep[]> {
  const world = new WaiterWorld(traceSeed, null, 2);
  const trace: WaiterTraceStep[] = [];
  const state = (overrides: Partial<WaiterModelState>): WaiterModelState => {
    const letter = world.letterRow();
    return {
      entries: world.entryCount(),
      resends: world.resends,
      entry: world.entryExists() ? "saved" : "none",
      letter: letter === null ? "none" : letter.status,
      triggerRows: world.triggersForSend(),
      boardUp: true,
      awake: false,
      inserted: false,
      kitchenLocked: world.locked,
      crashes: world.crashes,
      attempts: letter?.attempts ?? 0,
      retries: 0,
      locks: world.locks,
      ...overrides,
    };
  };
  try {
    trace.push({ action: null, state: state({}) });
    world.setLocked(true);
    trace.push({ action: "kitchenLocks", state: state({}) });
    world.postDirectForTrace();
    trace.push({ action: "memberPostsWaiter", state: state({ awake: true }) });
    world.browserResendsPost();
    trace.push({ action: "browserResendsPost", state: state({ awake: true }) });
    world.wake();
    trace.push({ action: "deliverFails", state: state({ awake: true }) });
    world.wake();
    trace.push({ action: "deliverFails", state: state({}) });
    world.setLocked(false);
    trace.push({ action: "kitchenUnlocks", state: state({}) });
    world.memberRetry();
    const requeue = world.observedRequeue;
    const insert = world.observedInsert;
    const mark = world.observedMark;
    if (requeue === null || insert === null || mark === null) throw new Error("trace boundaries were not observed");
    trace.push({
      action: "memberRetries",
      state: {
        ...state({ awake: true }),
        letter: requeue.status,
        attempts: requeue.attempts,
        retries: 1,
        triggerRows: requeue.triggerRows,
      },
    });
    trace.push({
      action: "deliverInsert",
      state: {
        ...state({ awake: true }),
        letter: insert.status,
        attempts: insert.attempts,
        inserted: true,
        triggerRows: insert.triggerRows,
        retries: 1,
      },
    });
    trace.push({
      action: "deliverMark",
      state: {
        ...state({ awake: false, retries: 1 }),
        letter: mark.status,
        attempts: mark.attempts,
        triggerRows: mark.triggerRows,
      },
    });
    return trace;
  } finally {
    world.cleanup();
  }
}

export function waiterSeedsFromEnv(defaultCount = 300): number[] {
  const single = process.env["DST_SEED"];
  if (single !== undefined && single.trim() !== "") {
    const parsed = Number.parseInt(single.trim(), 10);
    if (!Number.isFinite(parsed)) throw new Error("invalid DST_SEED: " + single);
    return [parsed];
  }
  const rawCount = process.env["DST_SEEDS"];
  const count = rawCount !== undefined && rawCount.trim() !== "" ? Number.parseInt(rawCount.trim(), 10) : defaultCount;
  if (!Number.isFinite(count) || count <= 0) throw new Error("invalid DST_SEEDS: " + String(rawCount));
  const seeds: number[] = [];
  for (let i = 1; i <= count; i += 1) seeds.push(i);
  return seeds;
}

export function writeWaiterTraceJsonl(filePath: string, trace: readonly WaiterTraceStep[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, trace.map((s) => JSON.stringify(s)).join("\n") + "\n", "utf8");
}

export function waiterSimRootEmpty(): boolean {
  if (simRoot === null || !existsSync(simRoot)) return true;
  if (readdirSync(simRoot).length !== 0) return false;
  rmSync(simRoot, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
  simRoot = null;
  return true;
}

export function formatWaiterFailure(run: WaiterSeedRun): string {
  const lines = ["DST_SEED=" + String(run.seed) + " failed (" + String(run.violations.length) + " violations)"];
  for (const v of run.violations)
    lines.push("  step=" + String(v.stepIndex) + " [" + v.invariantId + "] " + v.action + ": " + v.detail);
  return lines.join("\n");
}
