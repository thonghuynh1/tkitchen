import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { closeWorld, judgeRows, makeWorld, postPing, T0 } from "../../../../../modules/judge/tests/router-world.ts";

it("R3: judgment waiting for BEGIN IMMEDIATE must expire", async () => {
  const world = makeWorld();
  const timeoutMs = 1000;
  const shared = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(`
    const { DatabaseSync } = require('node:sqlite');
    const { workerData } = require('node:worker_threads');
    const shared = new Int32Array(workerData.buffer);
    const db = new DatabaseSync(workerData.path);
    db.exec('BEGIN IMMEDIATE');
    Atomics.store(shared, 0, 1);
    Atomics.notify(shared, 0);
    if (Atomics.wait(shared, 1, 0, 8000) === 'timed-out') throw new Error('apply never entered');
    Atomics.wait(shared, 2, 0, 120);
    Atomics.store(shared, 2, 1); // Shared test clock crosses deadline before the writer unlocks.
    db.exec('ROLLBACK');
    Atomics.store(shared, 3, 1);
    db.close();
  `, { eval: true, workerData: { buffer: shared.buffer, path: join(world.dir, "kitchen.db") } });
  const exit = new Promise<number>((resolve) => worker.once("exit", resolve));
  let workerError: Error | undefined;
  worker.on("error", (error) => { workerError = error; });
  try {
    const router = world.makeRouter({ caps: { maxParallel: 1, maxPerHour: 10, timeoutMs } });
    world.runner.holdRun();
    const ping = postPing(world, "@waiter before deadline");
    await router.start();
    expect(world.judge.pingAnswers()[0]?.state).toBe("judging");
    const deadline = String(judgeRows(world).sessions[0]?.deadline_at);
    expect(Atomics.wait(shared, 0, 0, 5000)).not.toBe("timed-out");
    expect(Atomics.load(shared, 0)).toBe(1);
    const clock = vi.spyOn(world.clock, "now").mockImplementation(() =>
      new Date(Date.parse(T0) + timeoutMs + (Atomics.load(shared, 2) === 0 ? -1 : 1)),
    );
    const apply = world.kitchen.applyJudgment.bind(world.kitchen);
    let applyTiming;
    const called = vi.spyOn(world.kitchen, "applyJudgment").mockImplementation((input) => {
      const lockedAtCall = Atomics.load(shared, 3) === 0;
      const start = performance.now();
      Atomics.store(shared, 1, 1);
      Atomics.notify(shared, 1);
      try { return apply(input); }
      finally {
        applyTiming = {
          lockedAtCall, waitedMs: Math.round(performance.now() - start),
          sampled: input.now, afterWait: world.clock.now().toISOString(), moves: JSON.parse(input.movesJson),
        };
      }
    });
    world.runner.releaseRun();
    await router.idle();
    clock.mockRestore();
    expect(await exit, workerError?.message).toBe(0);
    const state = {
      deadline, timing: applyTiming, label: world.chatStore.waiterLabel(ping),
      sessions: judgeRows(world).sessions.map(({ status, failure, ended_at }) => ({ status, failure, ended_at })),
      dispositions: world.kitchen.listDispositions({ consumer: "judge" }).length,
    };
    console.log("R3", JSON.stringify(state));
    expect(called).toHaveBeenCalledTimes(1);
    expect(state.timing).toMatchObject({
      lockedAtCall: true,
      sampled: new Date(Date.parse(deadline) - 1).toISOString(),
      afterWait: new Date(Date.parse(deadline) + 1).toISOString(),
      moves: [{ kind: "reply", to: 1 }],
    });
    expect(state.timing?.waitedMs).toBeGreaterThanOrEqual(100);
    expect(Atomics.load(shared, 3)).toBe(1);
    expect.soft(state.sessions).toMatchObject([{ status: "failed", failure: "timed out" }]);
    expect.soft(state.label).toMatchObject({ status: "not_answered", reason: "waiter timed out" });
    expect.soft(state.dispositions).toBe(0);
  } finally {
    await worker.terminate();
    closeWorld(world);
  }
});
