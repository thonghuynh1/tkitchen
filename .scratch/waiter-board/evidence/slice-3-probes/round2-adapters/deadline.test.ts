import { expect, it, vi } from "vitest";
import { closeWorld, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";

it("Q6 never starts a runner after the deadline sleep rejects with ProcessCrash", async () => {
  const observations: { turns: number; events: string[] }[] = [];
  // Sweep the microtask boundary around the pending sentinel. A crash once a run
  // is already in flight is not a violation of this assertion.
  for (let turns = 0; turns <= 6; turns++) {
    const world = makeWorld();
    const crash = new ProcessCrash("deadline sleep");
    const events: string[] = [];
    const run = world.runner.run.bind(world.runner);
    vi.spyOn(world.runner, "run").mockImplementation((...args) => {
      events.push("run started");
      return run(...args);
    });
    const router = world.makeRouter({ scheduler: { sleep: (ms) => {
      if (ms !== 300_000) return world.clock.sleep(ms);
      const gate = Promise.withResolvers<void>();
      const reject = (left: number): void => {
        if (left > 0) { queueMicrotask(() => reject(left - 1)); return; }
        events.push("deadline rejected");
        gate.reject(crash);
      };
      reject(turns);
      return gate.promise;
    } } });
    try {
      postPing(world, "@waiter deadline crash");
      const start = await router.start().catch((error: unknown) => error);
      const idle = await router.idle().catch((error: unknown) => error);
      expect(start ?? idle).toBe(crash);
      observations.push({ turns, events });
    } finally {
      await router.stop();
      closeWorld(world);
    }
  }
  console.log("Q6", JSON.stringify(observations));
  const startsAfterCrash = observations.filter(({ events }) =>
    events.indexOf("run started") > events.indexOf("deadline rejected"));
  expect(startsAfterCrash).toEqual([]);
});
