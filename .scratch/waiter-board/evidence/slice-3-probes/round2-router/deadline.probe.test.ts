import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { closeWorld, judgeRows, makeWorld, postPing, T0 } from "../../../../../modules/judge/tests/router-world.ts";
import { KitchenStore } from "../../../../../modules/triggers/adapters.ts";

it("P7: a clockless store refuses judgment acquired past deadline", async () => {
  const world = makeWorld();
  const path = join(world.dir, "kitchen.db");
  const store = new KitchenStore(path);
  const timeoutMs = 1000;
  const shared = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
  let worker: Worker | undefined;
  try {
    const router = world.makeRouter({ store, caps: { maxParallel: 1, maxPerHour: 10, timeoutMs } });
    world.runner.holdRun();
    const ping = postPing(world, "@waiter clockless store");
    await router.start();
    expect(store.pingAnswers()).toMatchObject([{ state: "judging" }]);
    const deadline = String(judgeRows(world).sessions[0]?.deadline_at);
    const beforeExpiry = new Date(Date.parse(T0) + timeoutMs - 1);
    const afterExpiry = new Date(Date.parse(T0) + timeoutMs + 1);
    vi.spyOn(world.clock, "now").mockImplementation(() => (Atomics.load(shared, 2) === 0 ? beforeExpiry : afterExpiry));
    worker = new Worker(
      `
      const { DatabaseSync } = require('node:sqlite');
      const { workerData } = require('node:worker_threads');
      const shared = new Int32Array(workerData.buffer);
      const db = new DatabaseSync(workerData.path);
      db.exec('BEGIN IMMEDIATE');
      Atomics.store(shared, 0, 1);
      Atomics.notify(shared, 0);
      if (Atomics.wait(shared, 1, 0, 5000) === 'timed-out') throw new Error('apply never entered');
      Atomics.wait(shared, 3, 0, 120);
      Atomics.store(shared, 2, 1); // Advance the shared clock before letting the judge acquire its writer.
      db.exec('ROLLBACK');
      db.close();
    `,
      { eval: true, workerData: { buffer: shared.buffer, path } },
    );
    let workerError: Error | undefined;
    worker.on("error", (error) => {
      workerError = error;
    });
    const exit = new Promise<number>((resolve) => worker!.once("exit", resolve));
    expect(Atomics.wait(shared, 0, 0, 5000)).not.toBe("timed-out");
    expect(Atomics.load(shared, 0)).toBe(1);
    const apply = store.applyJudgment.bind(store);
    const observation: {
      timing?: { sampled: string; afterWait: string; waitedMs: number; result: "applied" | "refused" };
    } = {};
    const called = vi.spyOn(store, "applyJudgment").mockImplementation((input) => {
      const start = performance.now();
      Atomics.store(shared, 1, 1);
      Atomics.notify(shared, 1);
      const result = apply(input);
      observation.timing = {
        sampled: input.now,
        afterWait: world.clock.now().toISOString(),
        waitedMs: Math.round(performance.now() - start),
        result,
      };
      return result;
    });
    world.runner.releaseRun();
    await router.idle();
    expect(await exit, workerError?.message).toBe(0);
    expect(called).toHaveBeenCalledTimes(1);
    const { timing } = observation;
    const state = {
      deadline,
      timing,
      label: world.chatStore.waiterLabel(ping),
      sessions: judgeRows(world).sessions.map(({ status, failure, post_result }) => ({ status, failure, post_result })),
      dispositions: store.listDispositions({ consumer: "judge" }).length,
    };
    console.log("P7", JSON.stringify(state));
    expect(timing).toMatchObject({ sampled: beforeExpiry.toISOString(), afterWait: afterExpiry.toISOString() });
    expect(Date.parse(beforeExpiry.toISOString())).toBeLessThan(Date.parse(deadline));
    expect(Date.parse(afterExpiry.toISOString())).toBeGreaterThan(Date.parse(deadline));
    expect(timing?.waitedMs).toBeGreaterThanOrEqual(100);
    expect.soft(timing?.result, "result after acquiring the SQLite writer past expiry").toBe("refused");
    expect.soft(state.dispositions).toBe(0);
    expect(state.label).toMatchObject({ status: "not_answered", reason: "waiter timed out" });
  } finally {
    await worker?.terminate();
    vi.restoreAllMocks();
    store.close();
    closeWorld(world);
  }
});
