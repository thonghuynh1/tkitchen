import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProcessCrash } from "../../platform/index.ts";
import type { Scheduler } from "../../platform/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import type { JudgeLabels, JudgeRunner, JudgeStore } from "../index.ts";
import { JudgeRouter, waiterReplyId } from "../index.ts";
import { closeWorld, makeWorld, postPing, sessionCount, T0 } from "./router-world.ts";

const TEST_TIMEOUT_MS = 10_000;
const FLUSH_TURNS = 20;
const WAIT_TURNS = 10;
const FIRST_RETRY_MS = 1000;
const SECOND_RETRY_MS = 2000;
const BUSY_ERRCODE = 5;
const NO_FAILURES_LEFT = 0;
const ONE_FAILURE = 1;
const NO_DELAY_MS = 0;
const NO_CALLS: readonly number[] = [];
const ONE_PING_CALL: readonly number[] = [1];
const TWO_PING_CALL: readonly number[] = [2];
const NO_SESSIONS = 0;
const ONE_SESSION = 1;
const TWO_SESSIONS = 2;
const TWO_SINGLE_CALLS: readonly number[] = [1, 1];

async function flushTurns(): Promise<void> {
  for (let turn = 0; turn < FLUSH_TURNS; turn += 1) {
    await Promise.resolve();
  }
}

async function waitForRunnerCall(calls: readonly number[]): Promise<void> {
  for (let turn = 0; turn < WAIT_TURNS && calls.length === NO_CALLS.length; turn += 1) {
    await Promise.resolve();
  }
}

function makeFlakyStartStore(store: JudgeStore): JudgeStore {
  let throwsLeft = ONE_FAILURE;
  function startSession(input: Readonly<Parameters<JudgeStore["startSession"]>[0]>): void {
    if (throwsLeft > NO_FAILURES_LEFT) {
      throwsLeft -= ONE_FAILURE;
      throw new Error("start failed");
    }
    store.startSession(input);
  }
  return new Proxy(store, {
    get(held: JudgeStore, key: string | symbol): unknown {
      if (key === "startSession") {
        return startSession;
      }
      const value: unknown = Reflect.get(held, key, held);
      if (typeof value === "function") {
        return value.bind(held);
      }
      return value;
    },
  });
}

function makeFlakyScheduler(): Scheduler {
  let throwsLeft = ONE_FAILURE;
  return {
    sleep: (ms: number): Promise<void> => {
      if (throwsLeft > NO_FAILURES_LEFT) {
        throwsLeft -= ONE_FAILURE;
        throw new Error("scheduler down");
      }
      if (ms === NO_DELAY_MS) {
        return Promise.resolve();
      }
      return new Promise<void>(() => {});
    },
  };
}

type LabelWrite = (
  entryKey: string,
  answer: "thinking" | "replied" | "not_answered" | null,
  reason: string | null,
) => void;

function makeBusyLabels(isLocked: () => boolean, blockedEntry: () => string, write: LabelWrite): JudgeLabels {
  return {
    setAnswer: (...args: Readonly<Parameters<JudgeLabels["setAnswer"]>>): void => {
      const [, entryKey, answer, reason] = args;
      if (isLocked() && (entryKey === blockedEntry() || answer === null)) {
        throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY", errcode: BUSY_ERRCODE });
      }
      write(entryKey, answer, reason);
    },
  };
}

function makeFlakyThinkingLabels(write: LabelWrite): JudgeLabels {
  let throwsLeft = ONE_FAILURE;
  return {
    setAnswer: (...args: Readonly<Parameters<JudgeLabels["setAnswer"]>>): void => {
      const [, entryKey, answer, reason] = args;
      if (answer === "thinking" && throwsLeft > NO_FAILURES_LEFT) {
        throwsLeft -= ONE_FAILURE;
        throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
      }
      write(entryKey, answer, reason);
    },
  };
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
      await waitForRunnerCall(world.runner.calls);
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
      await waitForRunnerCall(world.runner.calls);
      const second = postPing(world, "@waiter second");
      world.router.notify();
      expect(world.chatStore.waiterLabel(second)?.status).toBe("received");
      world.runner.releaseRun();
      await world.router.idle();
      expect(sessionCount(world)).toBe(TWO_SESSIONS);
      expect(world.runner.calls).toStrictEqual(TWO_SINGLE_CALLS);
      expect(
        world.chatStore.listEntriesAfter(world.cardId, 0).filter((entry) => entry.authorId === "waiter"),
      ).toHaveLength(TWO_SESSIONS);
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
        pingIdFor: () => "unused",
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
      const router = world.makeRouter({ scheduler: makeFlakyScheduler() });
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

  it(
    "ordinary startSession failure releases the hold and retries on next notify",
    async (): Promise<void> => {
      const world = makeWorld();
      try {
        const router = world.makeRouter({ store: makeFlakyStartStore(world.judge) });
        await router.start();
        const pingId = postPing(world, "@waiter hello");
        router.notify();
        await router.idle();
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "received" });
        const holds = new DatabaseSync(join(world.dir, "kitchen.db"), { readOnly: true });
        try {
          expect(holds.prepare("SELECT COUNT(*) AS n FROM judge_hold").get()).toMatchObject({ n: NO_SESSIONS });
        } finally {
          holds.close();
        }
        router.notify();
        await router.idle();
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "replied" });
        expect(sessionCount(world)).toBe(ONE_SESSION);
      } finally {
        closeWorld(world);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "one startSession failure is retried without another notify",
    async (): Promise<void> => {
      const world = makeWorld();
      try {
        const router = world.makeRouter({ store: makeFlakyStartStore(world.judge) });
        await router.start();
        const pingId = postPing(world, "@waiter hello");
        router.notify();
        await router.idle();
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "received" });
        expect(world.runner.calls).toStrictEqual(NO_CALLS);
        world.clock.advance(FIRST_RETRY_MS);
        world.clock.fireTimers();
        await flushTurns();
        await router.idle();
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "replied" });
        expect(world.runner.calls).toStrictEqual(ONE_PING_CALL);
        expect(sessionCount(world)).toBe(ONE_SESSION);
      } finally {
        closeWorld(world);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "busy compensation writes recover after the lock clears",
    async (): Promise<void> => {
      const world = makeWorld();
      try {
        let locked = true;
        let secondId = "";
        const router = world.makeRouter({
          labels: makeBusyLabels(
            (): boolean => locked,
            (): string => secondId,
            (entryKey, answer, reason): void => {
              world.chatStore.setAnswer(entryKey, answer, reason);
            },
          ),
        });
        await router.start();
        const firstId = postPing(world, "@waiter first");
        secondId = postPing(world, "@waiter second");
        router.notify();
        await router.idle();
        expect(world.chatStore.waiterLabel(firstId)).toMatchObject({ status: "thinking" });
        expect({ calls: world.runner.calls, sessions: sessionCount(world) }).toStrictEqual({
          calls: NO_CALLS,
          sessions: NO_SESSIONS,
        });
        locked = false;
        world.clock.advance(FIRST_RETRY_MS);
        world.clock.fireTimers();
        await flushTurns();
        await router.idle();
        world.clock.advance(SECOND_RETRY_MS);
        world.clock.fireTimers();
        await flushTurns();
        await router.idle();
        expect([world.chatStore.waiterLabel(firstId), world.chatStore.waiterLabel(secondId)]).toMatchObject([
          { status: "replied" },
          { status: "replied" },
        ]);
        expect({ calls: world.runner.calls, sessions: sessionCount(world) }).toStrictEqual({
          calls: TWO_PING_CALL,
          sessions: ONE_SESSION,
        });
      } finally {
        closeWorld(world);
      }
    },
    TEST_TIMEOUT_MS,
  );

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

  it(
    "one failed thinking label write leaves the ping eligible for the next notify",
    async (): Promise<void> => {
      const world = makeWorld();
      try {
        const router = world.makeRouter({
          labels: makeFlakyThinkingLabels((entryKey, answer, reason): void => {
            world.chatStore.setAnswer(entryKey, answer, reason);
          }),
        });
        await router.start();
        const pingId = postPing(world, "@waiter hello");
        router.notify();
        await router.idle();
        expect(sessionCount(world)).toBe(NO_SESSIONS);
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "received" });
        router.notify();
        await router.idle();
        expect(sessionCount(world)).toBe(ONE_SESSION);
        expect(world.chatStore.waiterLabel(pingId)).toMatchObject({ status: "replied" });
      } finally {
        closeWorld(world);
      }
    },
    TEST_TIMEOUT_MS,
  );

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
