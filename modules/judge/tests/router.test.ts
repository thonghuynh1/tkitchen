import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../chat/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import type { Scheduler } from "../../platform/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { waiterPing } from "../../waiter/index.ts";
import { JudgeRouter, waiterReplyId } from "../index.ts";
import type { JudgeMove, JudgeOutcome, JudgeRunner, JudgeStore } from "../index.ts";

const T0 = "2026-01-01T00:00:00.000Z";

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
  sleep(): Promise<void> {
    return Promise.resolve();
  }
  advance(ms: number): void {
    this.ms += ms;
  }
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
  async run(input: { pingSeqs: number[] }): Promise<JudgeOutcome> {
    this.calls.push(input.pingSeqs.length);
    if (this.gate !== null) await this.gate;
    const moves: JudgeMove[] = input.pingSeqs.map((seq) =>
      this.escalate
        ? { kind: "escalate", to: seq, reason: "a person must decide" }
        : { kind: "reply", to: seq, text: "answer to " + String(seq) },
    );
    return { ok: true, moves, tokens: 12, sessionFile: "session.jsonl" };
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

interface World {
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
}

function makeWorld(ownerLogin: string | null = "alice"): World {
  const dir = mkdtempSync(join(tmpdir(), "tkitchen-judge-router-"));
  const boardPath = join(dir, "board.db");
  const kitchen = new KitchenStore(join(dir, "kitchen.db"));
  const cardStore = new SqliteCardStore(boardPath);
  const chatStore = new SqliteChatStore(boardPath);
  const clock = new TestClock();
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
  };
  const makeRouter = (overrides: Partial<ConstructorParameters<typeof JudgeRouter>[0]> = {}): JudgeRouter =>
    new JudgeRouter({
      store: kitchen,
      runner,
      labels: {
        setAnswer: (card, entry, answer, reason) => {
          void card;
          chatStore.setAnswer(entry, answer, reason);
        },
      },
      replies: {
        post: (input) => {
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
      chat: {
        lines: (card) =>
          chatStore.listEntriesAfter(requireCardId(card), 0).map((entry) => ({
            entryId: entry.id,
            seq: entry.seq,
            authorLogin: entry.authorLogin,
            at: entry.createdAt,
            replyToId: entry.replyToId,
            text: entry.text,
          })),
      },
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

function postPing(world: World, text: string, replyToId: ChatEntryId | null = null): ChatEntryId {
  world.seq += 1;
  const entry = world.chatStore.appendEntry({
    id: requireEntryId("ping-entry-" + String(world.seq).padStart(4, "0")),
    cardId: world.cardId,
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
      cardId: world.cardId,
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

function closeWorld(world: World): void {
  world.cardStore.close();
  world.chatStore.close();
  world.kitchen.close();
  rmSync(world.dir, { recursive: true, force: true });
}

function sessionCount(world: World): number {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM judge_session").get();
    return typeof row?.["n"] === "number" ? row["n"] : 0;
  } finally {
    db.close();
  }
}

describe("JudgeRouter", () => {
  it("answers one ping end to end", async () => {
    const world = makeWorld();
    try {
      await world.router.start();
      world.runner.holdRun();
      const pingId = postPing(world, "@waiter what is next?");
      world.router.notify();
      await Promise.resolve();
      await Promise.resolve();
      for (let i = 0; i < 10 && world.runner.calls.length === 0; i += 1) await Promise.resolve();
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("thinking");
      world.runner.releaseRun();
      await world.router.idle();
      const entries = world.chatStore.listEntriesAfter(world.cardId, 0);
      const waiterEntries = entries.filter((entry) => entry.authorId === "waiter");
      expect(waiterEntries).toHaveLength(1);
      expect(waiterEntries[0]?.replyToId).toBe(pingId);
      expect(waiterEntries[0]?.text).toBe("answer to 1");
      const sessionId = world.judge.pingAnswers()[0]?.sessionId ?? "";
      expect(waiterEntries[0]?.id).toBe(waiterReplyId(sessionId, 0));
      expect(world.judge.pingAnswers()).toMatchObject([{ state: "judged", posted: true }]);
      expect(world.kitchen.listDispositions({ consumer: "judge" })).toMatchObject([{ outcome: "replied" }]);
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("replied");
      expect(world.chatStore.waiterLabel(pingId)?.rev).toBeGreaterThan(1);
    } finally {
      closeWorld(world);
    }
  });

  it("escalate tags the owner, or says Host owner", async () => {
    for (const [ownerLogin, expected] of [
      ["alice", "@alice a person must decide"],
      [null, "Host owner: a person must decide"],
    ] as const) {
      const world = makeWorld(ownerLogin);
      try {
        world.runner.escalate = true;
        await world.router.start();
        postPing(world, "@waiter decide this");
        world.router.notify();
        await world.router.idle();
        const waiterEntry = world.chatStore
          .listEntriesAfter(world.cardId, 0)
          .find((entry) => entry.authorId === "waiter");
        expect(waiterEntry?.text).toBe(expected);
        expect(world.kitchen.listDispositions({ consumer: "judge" })).toMatchObject([{ outcome: "escalated" }]);
      } finally {
        closeWorld(world);
      }
    }
  });

  it("second ping waits for the hold, then is judged once", async () => {
    const world = makeWorld();
    try {
      await world.router.start();
      world.runner.holdRun();
      postPing(world, "@waiter first");
      world.router.notify();
      for (let i = 0; i < 10 && world.runner.calls.length === 0; i += 1) await Promise.resolve();
      const second = postPing(world, "@waiter second");
      world.router.notify();
      expect(world.chatStore.waiterLabel(second)?.status).toBe("received");
      world.runner.releaseRun();
      await world.router.idle();
      expect(sessionCount(world)).toBe(2);
      expect(world.runner.calls).toEqual([1, 1]);
      expect(
        world.chatStore.listEntriesAfter(world.cardId, 0).filter((entry) => entry.authorId === "waiter"),
      ).toHaveLength(2);
    } finally {
      closeWorld(world);
    }
  });

  it("notify swallows judge failures but not crashes", async () => {
    const world = makeWorld();
    try {
      const failingStore: JudgeStore = {
        ...world.judge,
        eligiblePings: (): BoardTrigger[] => {
          throw new Error("store down");
        },
      };
      const failingRouter = new JudgeRouter({
        store: failingStore,
        runner: world.runner,
        labels: { setAnswer: () => undefined },
        replies: { post: () => "posted" },
        cards: { isLive: () => true },
        chat: { lines: () => [] },
        owner: { login: () => null },
        clock: world.clock,
        scheduler: world.clock,
        ids: { next: () => "session-x-0001" },
        caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 1000 },
        guide: "g",
      });
      expect(() => failingRouter.notify()).not.toThrow();
      await failingRouter.idle();

      const crashStore: JudgeStore = {
        ...world.judge,
        eligiblePings: (): BoardTrigger[] => {
          throw new ProcessCrash("boom");
        },
      };
      const crashRouter = new JudgeRouter({
        store: crashStore,
        runner: world.runner,
        labels: { setAnswer: () => undefined },
        replies: { post: () => "posted" },
        cards: { isLive: () => true },
        chat: { lines: () => [] },
        owner: { login: () => null },
        clock: world.clock,
        scheduler: world.clock,
        ids: { next: () => "session-x-0001" },
        caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 1000 },
        guide: "g",
      });
      crashRouter.notify();
      await expect(crashRouter.idle()).rejects.toBeInstanceOf(ProcessCrash);
    } finally {
      closeWorld(world);
    }
  });

  it("not ready at start", async () => {
    const world = makeWorld();
    try {
      world.runner.readiness = { ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" };
      const pingId = postPing(world, "@waiter hello");
      await world.router.start();
      expect(world.logs).toContain("waiter: no judge on this host (TKITCHEN_JUDGE_MODEL is not set)");
      expect(world.judge.pingAnswers()).toMatchObject([{ state: "not_answered", reason: "no waiter on this host" }]);
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("not_answered");
      expect(sessionCount(world)).toBe(0);
    } finally {
      closeWorld(world);
    }
  });

  it("sync scheduler failure does not throw from notify and does not stick", async () => {
    const world = makeWorld();
    try {
      let throwsLeft = 1;
      const scheduler: Scheduler = {
        sleep: (): Promise<void> => {
          if (throwsLeft > 0) {
            throwsLeft -= 1;
            throw new Error("scheduler down");
          }
          return Promise.resolve();
        },
      };
      const router = world.makeRouter({ scheduler });
      await router.start();
      const pingId = postPing(world, "@waiter hello");
      expect(() => router.notify()).not.toThrow();
      await router.idle();
      expect(world.chatStore.waiterLabel(pingId)?.status).not.toBe("replied");
      router.notify();
      await router.idle();
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("replied");
    } finally {
      closeWorld(world);
    }
  });

  it("ordinary startSession failure releases the hold and retries on next notify", async () => {
    const world = makeWorld();
    try {
      let throwsLeft = 1;
      const store: JudgeStore = new Proxy(world.judge, {
        get: (held, key) => {
          if (key === "startSession") {
            return (input: Parameters<JudgeStore["startSession"]>[0]): void => {
              if (throwsLeft > 0) {
                throwsLeft -= 1;
                throw new Error("start failed");
              }
              held.startSession(input);
            };
          }
          const value: unknown = Reflect.get(held, key, held);
          return typeof value === "function" ? value.bind(held) : value;
        },
      });
      const router = world.makeRouter({ store });
      await router.start();
      const pingId = postPing(world, "@waiter hello");
      router.notify();
      await router.idle();
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("received");
      const holds = new DatabaseSync(join(world.dir, "kitchen.db"), { readOnly: true });
      try {
        expect(holds.prepare("SELECT COUNT(*) AS n FROM judge_hold").get()?.["n"]).toBe(0);
      } finally {
        holds.close();
      }
      router.notify();
      await router.idle();
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("replied");
      expect(sessionCount(world)).toBe(1);
    } finally {
      closeWorld(world);
    }
  });

  it("stop after readiness resolves does not mark pings not_answered", async () => {
    const world = makeWorld();
    try {
      const resolvers: (() => void)[] = [];
      const gate = new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      const runner: JudgeRunner = {
        check: async () => {
          await gate;
          return { ready: false, reason: "no judge" };
        },
        run: world.runner.run.bind(world.runner),
      };
      const router = world.makeRouter({ runner });
      const starting = router.start();
      const pingId = postPing(world, "@waiter hello");
      router.notify();
      await Promise.resolve();
      await router.stop();
      resolvers[0]?.();
      await starting;
      await router.idle();
      expect(world.judge.pingAnswers()).toHaveLength(0);
      expect(world.chatStore.waiterLabel(pingId)?.status).not.toBe("not_answered");
    } finally {
      closeWorld(world);
    }
  });

  it("one failed thinking label write leaves the ping eligible for the next notify", async () => {
    const world = makeWorld();
    try {
      let throwsLeft = 1;
      const router = world.makeRouter({
        labels: {
          setAnswer: (card, entry, answer, reason) => {
            void card;
            if (answer === "thinking" && throwsLeft > 0) {
              throwsLeft -= 1;
              throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
            }
            world.chatStore.setAnswer(entry, answer, reason);
          },
        },
      });
      await router.start();
      const pingId = postPing(world, "@waiter hello");
      router.notify();
      await router.idle();
      expect(sessionCount(world)).toBe(0);
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("received");
      router.notify();
      await router.idle();
      expect(sessionCount(world)).toBe(1);
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("replied");
    } finally {
      closeWorld(world);
    }
  });

  it("not ready at start leaves pings on archived cards untouched", async () => {
    const world = makeWorld();
    try {
      world.runner.readiness = { ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" };
      const pingId = postPing(world, "@waiter hello");
      world.cardStore.archiveCard(world.cardId, T0);
      await world.router.start();
      expect(world.judge.pingAnswers()).toHaveLength(0);
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("received");
      expect(sessionCount(world)).toBe(0);
    } finally {
      closeWorld(world);
    }
  });

  it("per-card start cap", async () => {
    const world = makeWorld();
    try {
      await world.router.start();
      for (let i = 0; i < 10; i += 1) {
        const pingId = postPing(world, "@waiter ping " + String(i));
        void pingId;
        world.router.notify();
        await world.router.idle();
        world.clock.advance(1000);
      }
      expect(sessionCount(world)).toBe(10);
      const capped = postPing(world, "@waiter one too many");
      world.router.notify();
      await world.router.idle();
      expect(sessionCount(world)).toBe(10);
      expect(world.chatStore.waiterLabel(capped)?.status).toBe("not_answered");
      expect(world.chatStore.waiterLabel(capped)?.reason).toBe("waiter limit reached, try later");
    } finally {
      closeWorld(world);
    }
  });
});
