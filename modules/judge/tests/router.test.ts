import { describe, expect, it } from "vitest";
import { ProcessCrash } from "../../platform/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { JudgeRouter, waiterReplyId } from "../index.ts";
import type { JudgeStore } from "../index.ts";
import { closeWorld, makeWorld, postPing, sessionCount } from "./router-world.ts";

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
