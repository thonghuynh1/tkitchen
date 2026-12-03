import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addCard, closeWorld, judgeRows, makeWorld, postPing } from "./router-world.ts";
import type { World } from "./router-world.ts";

async function flush(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}

const deadlineMs = 300_000;
let world: World;
beforeEach(() => {
  world = makeWorld();
});
afterEach(() => closeWorld(world));

async function running(): Promise<void> {
  world.runner.holdRun();
  postPing(world, "@waiter first");
  await world.router.start();
  expect(world.judge.pingAnswers()).toMatchObject([{ state: "judging" }]);
}

describe("judge faults", () => {
  it.each(["idle", "grace"])("deadline aborts, holds host slot until %s, and fences late decide", async (release) => {
    await running();
    const second = postPing(world, "@waiter second", null, addCard(world));
    world.clock.advance(deadlineMs);
    world.clock.fireTimers();
    world.router.notify();
    await flush();
    const rows = judgeRows(world);
    expect(rows.sessions).toMatchObject([{ status: "failed", failure: "timed out" }]);
    expect(rows.holds).toEqual([]);
    expect(world.judge.pingAnswers()).toMatchObject([{ state: "not_answered", reason: "waiter timed out" }]);
    expect(world.runner.signals[0]?.aborted).toBe(true);
    expect(world.chatStore.waiterLabel(second)?.status).toBe("received");
    if (release === "grace") {
      world.clock.advance(10_000);
      world.clock.fireTimers();
      await flush();
      expect(world.chatStore.waiterLabel(second)?.status).toBe("thinking");
    }
    world.runner.releaseRun();
    await world.router.idle();
    expect(world.judge.pingAnswers()).toMatchObject([{ state: "not_answered" }, { state: "judged" }]);
    expect(world.kitchen.listDispositions({ consumer: "judge" })).toHaveLength(1);
  });

  it("applyJudgment refuses after deadline even before timer fires", async () => {
    await running();
    world.clock.advance(deadlineMs + 1);
    world.runner.releaseRun();
    await world.router.idle();
    expect(judgeRows(world).sessions).toMatchObject([{ status: "failed", failure: "timed out" }]);
    expect(world.kitchen.listDispositions({ consumer: "judge" })).toEqual([]);
    expect(world.chatStore.listEntriesAfter(world.cardId, 0)).toHaveLength(1);
  });

  it.each([
    ["error", "waiter error"],
    ["no-decide", "waiter gave no answer"],
  ] as const)("runner %s marks not_answered", async (fault, reason) => {
    world.runner.fault = fault;
    await running();
    const second = postPing(world, "@waiter next", null, addCard(world));
    world.runner.fault = null;
    world.runner.releaseRun();
    await world.router.idle();
    expect(judgeRows(world).holds).toEqual([]);
    expect(world.judge.pingAnswers()).toMatchObject([{ state: "not_answered", reason }, { state: "judged" }]);
    expect(world.chatStore.waiterLabel(second)?.status).toBe("replied");
    expect(world.kitchen.listDispositions({ consumer: "judge" })).toHaveLength(1);
  });

  it("archive before and during judging", async () => {
    const pendingCard = addCard(world);
    const pending = postPing(world, "@waiter pending", null, pendingCard);
    world.cardStore.archiveCard(pendingCard, world.clock.now().toISOString());
    await running();
    expect(world.chatStore.waiterLabel(pending)?.status).toBe("received");
    world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString());
    world.router.cardArchived(world.cardId);
    expect(judgeRows(world).sessions).toMatchObject([{ status: "failed", failure: "card archived" }]);
    expect(judgeRows(world).holds).toEqual([]);
    expect(world.runner.signals[0]?.aborted).toBe(true);
    expect(world.router.sessionSlots()).toHaveLength(1);
    world.runner.releaseRun();
    await world.router.idle();
    expect(world.kitchen.listDispositions({ consumer: "judge" })).toEqual([]);
  });

  it("suppresses a committed reply when the card archives before posting", async () => {
    await running();
    world.postBusy = true;
    world.runner.releaseRun();
    await flush();
    expect(judgeRows(world).sessions).toMatchObject([{ status: "applied", post_result: null }]);
    world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString());
    world.router.cardArchived(world.cardId);
    world.postBusy = false;
    world.clock.advance(1000);
    world.clock.fireTimers();
    await world.router.idle();
    expect(judgeRows(world).sessions).toMatchObject([{ post_result: "suppressed" }]);
    expect(world.chatStore.listEntriesAfter(world.cardId, 0)).toHaveLength(1);
  });

  it("archive cannot abort an already committed runner at the outbox boundary", async () => {
    await running();
    world.beforePost = () => {
      world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString());
      world.router.cardArchived(world.cardId);
    };
    world.runner.releaseRun();
    await world.router.idle();
    expect(judgeRows(world).sessions).toMatchObject([{ status: "applied", post_result: "suppressed" }]);
    expect(world.runner.signals[0]?.aborted).toBe(false);
  });

  it("stop releases the judging row immediately when the runner settles on abort", async () => {
    await running();
    const stop = world.router.stop();
    world.runner.releaseRun();
    await stop;
    expect(judgeRows(world).holds).toEqual([]);
    expect(world.judge.pingAnswers()).toEqual([]);
    expect(world.kitchen.listDispositions({ consumer: "judge" })).toEqual([]);
  });

  it("stop aborts, waits up to 5 s, and abandons unfinished sessions", async () => {
    await running();
    const stop = world.router.stop();
    expect(world.runner.signals[0]?.aborted).toBe(true);
    world.clock.advance(4_999);
    world.clock.fireTimers();
    await flush();
    expect(world.judge.pingAnswers()).toMatchObject([{ state: "judging" }]);
    world.clock.advance(1);
    world.clock.fireTimers();
    await stop;
    expect(world.judge.pingAnswers()).toEqual([]);
    expect(judgeRows(world).holds).toEqual([]);
    world.runner.releaseRun();
    await world.router.start();
    await world.router.idle();
    expect(world.judge.pingAnswers()).toMatchObject([{ state: "judged" }]);
  });
});
