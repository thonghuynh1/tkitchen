import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProcessCrash } from "../../platform/index.ts";
import type { Scheduler } from "../../platform/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { JudgeRouter, memoryChatPort, waiterReplyId } from "../index.ts";
import type { JudgeRunner, JudgeStore } from "../index.ts";
import { closeWorld, makeWorld, postPing, sessionCount, T0 } from "./router-world.ts";
import {
  runMissingSummaryRetry,
  runPiMissingSummaryRetry,
  runSummaryUptoPromptSnapshot,
} from "./router-summary-cases.ts";
import { waiterPingId } from "../../waiter/index.ts";

const READY = { contextWindow: 1_000_000, model: "scripted", ready: true } as const;
const STALLED_CHECK = 2;
const SETTLE_DELAY_MS = 0;
const SECOND_RETRY_MS = 2000;
const SNAPSHOT_UPTO_SEQ = 121;

function stalledSecondCheck() {
  const world = makeWorld();
  const calls: string[] = [];
  const gates = { stalled: Promise.withResolvers<typeof READY>(), started: Promise.withResolvers<null>() };
  const pings = { first: postPing(world, "@waiter first"), second: postPing(world, "@waiter second") };
  world.judge.markNotAnswered({
    cardId: world.cardId,
    reason: "previous error",
    triggerIds: [waiterPingId(world.cardId, pings.first), waiterPingId(world.cardId, pings.second)],
  });
  async function check(): Promise<typeof READY> {
    calls.push("check");
    if (calls.length !== STALLED_CHECK) {
      return READY;
    }
    gates.started.resolve(null);
    return gates.stalled.promise;
  }
  const router = world.makeRouter({ runner: { check, run: world.runner.run.bind(world.runner) } });
  async function retryTwiceWhileChecking(): Promise<string[]> {
    const retried = [await router.retry(world.cardId, pings.first)];
    await gates.started.promise;
    retried.push(await router.retry(world.cardId, pings.second));
    return retried;
  }
  async function checksAfterStop(): Promise<string[]> {
    await router.stop();
    const before = calls.length;
    gates.stalled.resolve(READY);
    const settled = Promise.withResolvers<null>();
    setTimeout(() => {
      settled.resolve(null);
    }, SETTLE_DELAY_MS);
    await settled.promise;
    return calls.slice(before);
  }
  return { checksAfterStop, retryTwiceWhileChecking, router, world };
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
        pingIdFor: () => "unused",
        labels: { setAnswer: () => undefined },
        replies: { post: () => "posted" },
        cards: { isLive: () => true },
        chat: memoryChatPort(() => []),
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
        pingIdFor: () => "unused",
        labels: { setAnswer: () => undefined },
        replies: { post: () => "posted" },
        cards: { isLive: () => true },
        chat: memoryChatPort(() => []),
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
        sleep: (ms): Promise<void> => {
          if (throwsLeft > 0) {
            throwsLeft -= 1;
            throw new Error("scheduler down");
          }
          return ms === 0 ? Promise.resolve() : new Promise<void>(() => {});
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

  it("one startSession failure is retried without another notify", async () => {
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
      expect(world.runner.calls).toEqual([]);
      world.clock.advance(1000);
      world.clock.fireTimers();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      await router.idle();
      expect(world.chatStore.waiterLabel(pingId)?.status).toBe("replied");
      expect(world.runner.calls).toEqual([1]);
      expect(sessionCount(world)).toBe(1);
    } finally {
      closeWorld(world);
    }
  });

  it("busy compensation writes recover after the lock clears", async () => {
    const world = makeWorld();
    try {
      let locked = true;
      let secondId = "";
      const router = world.makeRouter({
        labels: {
          setAnswer: (card, entry, answer, reason) => {
            void card;
            if (locked && (entry === secondId || answer === null)) {
              throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY", errcode: 5 });
            }
            world.chatStore.setAnswer(entry, answer, reason);
          },
        },
      });
      await router.start();
      const firstId = postPing(world, "@waiter first");
      secondId = postPing(world, "@waiter second");
      router.notify();
      await router.idle();
      expect(world.chatStore.waiterLabel(firstId)?.status).toBe("thinking");
      expect(world.runner.calls).toEqual([]);
      expect(sessionCount(world)).toBe(0);
      locked = false;
      world.clock.advance(1000);
      world.clock.fireTimers();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      await router.idle();
      world.clock.advance(SECOND_RETRY_MS);
      world.clock.fireTimers();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      await router.idle();
      expect(world.chatStore.waiterLabel(firstId)?.status).toBe("replied");
      expect(world.chatStore.waiterLabel(secondId)?.status).toBe("replied");
      expect(world.runner.calls).toEqual([2]);
      expect(sessionCount(world)).toBe(1);
    } finally {
      closeWorld(world);
    }
  });

  it("a readiness check invalidated by a second Retry starts no new check after stop", async () => {
    expect.hasAssertions();
    const stall = stalledSecondCheck();
    try {
      await stall.router.start();
      await expect(stall.retryTwiceWhileChecking()).resolves.toStrictEqual(["retried", "retried"]);
      await expect(stall.checksAfterStop()).resolves.toStrictEqual([]);
    } finally {
      closeWorld(stall.world);
    }
  }, 10_000);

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

  it("skipped entries and decide without summary → refused, judge retried once", { timeout: 10_000 }, async () => {
    expect.hasAssertions();
    const outcome = await runMissingSummaryRetry();
    expect(outcome).toStrictEqual({
      attempts: STALLED_CHECK,
      inputCount: STALLED_CHECK,
      retryMentionedSummary: true,
      saved: { text: "summary up to newest prompt entry", uptoSeq: SNAPSHOT_UPTO_SEQ },
    });
  });

  it(
    "pi judge runner refuses missing summary and router retries in a second pi session (40k window)",
    { timeout: 10_000 },
    async () => {
      expect.hasAssertions();
      await expect(runPiMissingSummaryRetry()).resolves.toStrictEqual({
        answerStatus: "replied",
        retryMentionedSummary: true,
        saved: { text: "pi summary up to newest prompt entry", uptoSeq: SNAPSHOT_UPTO_SEQ },
        sessionsOpened: STALLED_CHECK,
      });
    },
  );

  it(
    "upto_seq is the newest entry in the prompt even if a message arrives during the session",
    { timeout: 10_000 },
    async () => {
      expect.hasAssertions();
      await expect(runSummaryUptoPromptSnapshot()).resolves.toStrictEqual({
        text: "summary of 1..121",
        uptoSeq: SNAPSHOT_UPTO_SEQ,
      });
    },
  );
});
