import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../chat/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { waiterPing, waiterPingId } from "../../waiter/index.ts";
import { JudgeRouter } from "../index.ts";
import type { JudgeInput, JudgeMove, JudgeOutcome, JudgeRunner, JudgeStore } from "../index.ts";
import { realChatPort } from "./real-chat-port.ts";

export const T0 = "2026-01-01T00:00:00.000Z";

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}
function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("bad entry id");
  return raw;
}

class TestClock {
  private ms = Date.parse(T0);
  now(): Date {
    return new Date(this.ms);
  }
  private timers: { at: number; resolve: () => void }[] = [];
  sleep(ms: number): Promise<void> {
    if (ms === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.timers.push({ at: this.ms + ms, resolve });
    });
  }
  fireTimers(): void {
    const due = this.timers.filter((timer) => timer.at <= this.ms);
    this.timers = this.timers.filter((timer) => timer.at > this.ms);
    for (const timer of due) timer.resolve();
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

function noSummary(): null {
  return null;
}

class ScriptedRunner implements JudgeRunner {
  readiness: { ready: true; model: string; contextWindow: number } | { ready: false; reason: string } = {
    ready: true,
    model: "scripted",
    contextWindow: 1_000_000,
  };
  escalate = false;
  gate: Promise<void> | null = null;
  release: (() => void) | null = null;
  calls: number[] = [];
  check(): Promise<{ ready: true; model: string; contextWindow: number } | { ready: false; reason: string }> {
    return Promise.resolve(this.readiness);
  }
  signals: AbortSignal[] = [];
  public inputs: JudgeInput[] = [];
  public summaryFor: (input: JudgeInput) => string | null = noSummary;
  fault: "error" | "no-decide" | null = null;
  async run(input: JudgeInput, { signal }: { signal: AbortSignal }): Promise<JudgeOutcome> {
    this.signals.push(signal);
    this.inputs.push(input);
    const fault = this.fault;
    this.calls.push(input.pingSeqs.length);
    if (this.gate !== null) await this.gate;
    if (fault !== null) return { ok: false, reason: fault, detail: fault, sessionFile: null };
    const moves: JudgeMove[] = input.pingSeqs.map((seq) =>
      this.escalate
        ? { kind: "escalate", to: seq, reason: "a person must decide" }
        : { kind: "reply", to: seq, text: "answer to " + String(seq) },
    );
    return { ok: true, moves, summary: this.summaryFor(input), tokens: 12, sessionFile: "session.jsonl" };
  }
  holdRun(): void {
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }
  releaseRun(): void {
    this.release?.();
    this.gate = null;
  }
}

export interface World {
  dir: string;
  boardPath: string;
  kitchen: KitchenStore;
  judge: JudgeStore;
  cardStore: SqliteCardStore;
  chatStore: SqliteChatStore;
  chat: ChatService;
  clock: TestClock;
  runner: ScriptedRunner;
  router: JudgeRouter;
  makeRouter: (overrides?: Partial<ConstructorParameters<typeof JudgeRouter>[0]>) => JudgeRouter;
  cardId: CardId;
  logs: string[];
  ownerLogin: string | null;
  seq: number;
  postBusy: boolean;
  beforePost: () => void;
}

export function makeWorld(ownerLogin: string | null = "alice"): World {
  const dir = mkdtempSync(join(tmpdir(), "tkitchen-judge-router-"));
  const boardPath = join(dir, "board.db");
  const clock = new TestClock();
  const kitchen = new KitchenStore(join(dir, "kitchen.db"), {}, () => clock.now().toISOString());
  const cardStore = new SqliteCardStore(boardPath);
  const chatStore = new SqliteChatStore(boardPath);
  let counter = 0;
  const ids = {
    next: (): string => {
      counter += 1;
      return "session-" + String(counter).padStart(4, "0");
    },
  };
  const cardId = requireCardId("card-judge-router-01");
  cardStore.createCard({
    id: cardId,
    title: "Card",
    column: "todo",
    ownerId: userIdFromGithub(1),
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
  });
  const chat = new ChatService({ store: chatStore, cards: cardStore, clock, ids });
  const runner = new ScriptedRunner();
  const logs: string[] = [];
  const base = {
    dir,
    boardPath,
    kitchen,
    judge: kitchen,
    cardStore,
    chatStore,
    chat,
    clock,
    runner,
    cardId,
    logs,
    ownerLogin,
    seq: 0,
    postBusy: false,
    beforePost: (): void => undefined,
  };
  const makeRouter = (overrides: Partial<ConstructorParameters<typeof JudgeRouter>[0]> = {}): JudgeRouter =>
    new JudgeRouter({
      store: kitchen,
      pingIdFor: (card, entry) => waiterPingId(requireCardId(card), entry),
      runner,
      labels: {
        setAnswer: (card, entry, answer, reason) => {
          void card;
          chatStore.setAnswer(entry, answer, reason);
        },
      },
      replies: {
        post: (input) => {
          world.beforePost();
          if (world.postBusy) throw new Error("SQLITE_BUSY");
          const outcome = chat.postWaiterEntry({
            id: requireEntryId(input.id),
            cardId: requireCardId(input.cardId),
            replyToId: input.replyToId === null ? null : requireEntryId(input.replyToId),
            text: input.text,
          });
          return outcome.ok ? "posted" : "archived";
        },
      },
      cards: {
        isLive: (card) => {
          const found = cardStore.getCard(requireCardId(card));
          return found !== null && found.archivedAt === null;
        },
      },
      chat: realChatPort(chatStore),
      owner: { login: () => base.ownerLogin },
      clock,
      scheduler: clock,
      ids,
      caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 300_000 },
      guide: "Judge guide.",
      log: (text) => logs.push(text),
      ...overrides,
    });
  const router = makeRouter();
  const world: World = { ...base, router, makeRouter };
  return world;
}

export function postPing(
  world: World,
  text: string,
  replyToId: ChatEntryId | null = null,
  cardKey = world.cardId,
): ChatEntryId {
  world.seq += 1;
  const entry = world.chatStore.appendEntry({
    id: requireEntryId("ping-entry-" + String(world.seq).padStart(4, "0")),
    cardId: cardKey,
    orderSlip: "slip-" + String(world.seq),
    replyToId,
    authorId: userIdFromGithub(2),
    authorLogin: "bob",
    text,
    mentionsWaiter: true,
    createdAt: world.clock.now().toISOString(),
  });
  const trigger: BoardTrigger = waiterPing(
    {
      entryId: entry.id,
      cardId: cardKey,
      seq: entry.seq,
      authorId: userIdFromGithub(2),
      text,
      createdAt: entry.createdAt,
      status: "pending",
      attempts: 0,
      dueAt: entry.createdAt,
    },
    "test-machine",
  );
  world.kitchen.insertEvent(trigger);
  world.chatStore.markDelivered(entry.id, world.clock.now());
  return entry.id;
}

export function closeWorld(world: World): void {
  world.cardStore.close();
  world.chatStore.close();
  world.kitchen.close();
  rmSync(world.dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
}

export function sessionCount(world: World): number {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM judge_session").get();
    return typeof row?.["n"] === "number" ? row["n"] : 0;
  } finally {
    db.close();
  }
}

export function addCard(world: World): CardId {
  const cardId = requireCardId("card-judge-router-02");
  world.cardStore.createCard({
    id: cardId,
    title: "Second card",
    column: "todo",
    ownerId: userIdFromGithub(1),
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
  });
  return cardId;
}

export function judgeRows(world: World): { sessions: Record<string, unknown>[]; holds: Record<string, unknown>[] } {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"), { readOnly: true });
  try {
    return {
      sessions: db.prepare("SELECT * FROM judge_session ORDER BY id").all(),
      holds: db.prepare("SELECT * FROM judge_hold").all(),
    };
  } finally {
    db.close();
  }
}

export function openBusyKitchen(dir: string, now: () => string, busyTimeoutMs: number): KitchenStore {
  return new KitchenStore(join(dir, "kitchen.db"), { busyTimeoutMs, retryBusy: false }, now);
}

export function holdKitchenWriteLock(dir: string): () => void {
  const locker = new DatabaseSync(join(dir, "kitchen.db"));
  locker.exec("BEGIN IMMEDIATE");
  return (): void => {
    locker.exec("ROLLBACK");
    locker.close();
  };
}
