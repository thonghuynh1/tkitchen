import { AT, NONE, ONE, PLAN, THREE, TWO } from "./ids.ts";
import { expect, it, vi } from "vitest";
import type { World } from "./dispatcher-world.ts";
import { openWorld } from "./dispatcher-world.ts";

async function finishedRun(world: World): Promise<string> {
  world.enqueue("alpha");
  await world.round();
  const run = world.store.listRuns(PLAN).at(NONE) ?? null;
  if (run === null) {
    throw new TypeError("expected a run in test");
  }
  world.store.finishRun({ at: AT, concern: null, outcome: "clean", runId: run.id });
  return run.id;
}

it(
  "wakes the router when the emitted marker cannot be written and adds nothing on the next round",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    const world = await openWorld(THREE);
    try {
      const runId = await finishedRun(world);
      vi.spyOn(world.store, "markTriggerEmitted").mockImplementationOnce(() => {
        throw new Error("kitchen database is busy");
      });
      await expect(world.round()).rejects.toThrow("kitchen database is busy");
      expect([world.announcedRunIds(), world.wakes()]).toStrictEqual([[runId], ONE]);
      await world.round();
      expect([world.announcedRunIds(), world.wakes()]).toStrictEqual([[runId], TWO]);
    } finally {
      await world.close();
    }
  },
);
