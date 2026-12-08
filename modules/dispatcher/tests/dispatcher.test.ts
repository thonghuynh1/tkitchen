import { AT, NONE, ONE, PLAN, THREE, TWO, runOf } from "./ids.ts";
import { expect, it } from "vitest";
import { ProcessCrash } from "../../platform/index.ts";
import type { WorkRun } from "../../plans/index.ts";
import type { World } from "./dispatcher-world.ts";
import { openWorld } from "./dispatcher-world.ts";

const ORPHAN_ONE = runOf("runorphan00000001");
const ORPHAN_TWO = runOf("runorphan00000002");

async function inWorld(maxRuns: number, body: (world: World) => Promise<void>): Promise<void> {
  const world = await openWorld(maxRuns);
  try {
    await body(world);
  } finally {
    await world.close();
  }
}

function present<Value>(value: Value | null): Value {
  if (value === null) {
    throw new TypeError("expected a value in test");
  }
  return value;
}

function firstOf<Value>(items: readonly Value[]): Value {
  if (items.length === NONE) {
    throw new TypeError("expected a first item in test");
  }
  return present(items[NONE] ?? null);
}

function firstRun(world: World): WorkRun {
  return firstOf(world.store.listRuns(PLAN));
}

function finishClean(world: World, run: WorkRun): void {
  world.store.finishRun({ at: AT, concern: null, outcome: "clean", runId: run.id });
}

function finishConcern(world: World, run: WorkRun, concern: string): void {
  world.store.finishRun({ at: AT, concern, outcome: "concern", runId: run.id });
}

function announcedMeta(world: World): Record<string, unknown> {
  return { ...firstOf(world.announcedTriggers()).meta };
}

async function launchHeldAndKill(world: World): Promise<WorkRun> {
  world.enqueue("alpha");
  await world.round();
  const run = firstRun(world);
  world.holdStep("alpha", run.id);
  world.kill("pid-100");
  return run;
}

function claimOrphan(world: World, runId: WorkRun["id"], token: string): void {
  world.store.claimNextWork({ at: AT, maxRuns: THREE, runId, token });
}

function seedOrphans(world: World): void {
  world.enqueue("alpha");
  world.enqueue("beta");
  claimOrphan(world, ORPHAN_ONE, "orphan-1");
  claimOrphan(world, ORPHAN_TWO, "orphan-2");
  world.store.startRun(ORPHAN_TWO, { at: AT, handle: "9999", sessionFile: null });
  world.holdStep("beta", ORPHAN_TWO);
  world.enqueue("gamma");
}

async function endOneRun(world: World): Promise<void> {
  world.enqueue("alpha");
  await world.round();
  finishClean(world, firstRun(world));
}

it("starts one run per requested work and records the launcher handle", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    expect(world.launched()).toStrictEqual(["work-alpha-0001"]);
    expect(firstRun(world)).toMatchObject({ handle: "pid-100", status: "starting" });
  });
});

it("spawns exactly one run when two rounds overlap on one requested work", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.overlappingRounds();
    expect(world.launched()).toHaveLength(ONE);
    expect(world.store.listRuns(PLAN)).toHaveLength(ONE);
  });
});

it("runs another round after the one in flight so a write during it is not lost", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    const first = world.round();
    world.enqueue("beta");
    await Promise.all([first, world.round()]);
    expect(world.launched()).toHaveLength(TWO);
  });
});

it("never exceeds MAX_RUNS and starts the next work when a slot frees", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(TWO, async (world) => {
    for (const name of ["alpha", "beta", "gamma", "delta"]) {
      world.enqueue(name);
    }
    await world.round();
    await world.round();
    expect(world.activeCount()).toBe(TWO);
    expect(world.launched()).toHaveLength(TWO);
    finishClean(world, firstRun(world));
    await world.round();
    expect(world.activeCount()).toBe(TWO);
    expect(world.launched()).toHaveLength(THREE);
  });
});

it("fails a killed run, revokes its token, frees its hold and announces it once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    const run = await launchHeldAndKill(world);
    await world.round();
    await world.round();
    expect(firstRun(world).status).toBe("failed");
    expect(world.store.authenticateRunToken({ planId: PLAN, token: "token-0001" }).kind).toBe("unauthorized");
    expect(world.holders()).toBe(NONE);
    expect(world.announcedRunIds()).toStrictEqual([run.id]);
    expect(world.wakes()).toBe(ONE);
  });
});

it("announces a clean finish with its role and step, once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    finishClean(world, firstRun(world));
    await world.round();
    await world.round();
    expect(announcedMeta(world)).toMatchObject({
      concern: null,
      outcome: "clean",
      role: "implementer",
      stepKey: "alpha",
    });
    expect(firstOf(world.announcedTriggers()).threads).toStrictEqual(["board:card-dispatcher-1"]);
    expect(world.wakes()).toBe(ONE);
  });
});

it("carries a concern into the announcement", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    finishConcern(world, firstRun(world), "tests are red");
    await world.round();
    expect(announcedMeta(world)).toMatchObject({ concern: "tests are red", outcome: "concern" });
  });
});

it("does not wake the router again for a run another contender already marked", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    const run = firstRun(world);
    finishClean(world, run);
    world.store.markTriggerEmitted(run.id, AT);
    await world.round();
    expect(world.wakes()).toBe(NONE);
    expect(world.announcedRunIds()).toStrictEqual([]);
  });
});

it(
  "fails the run, reports the error and carries on when the launcher cannot start it",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await inWorld(THREE, async (world) => {
      world.failStartsWith("pwsh is missing");
      world.enqueue("alpha");
      world.enqueue("beta");
      await world.round();
      const runs = world.store.listRuns(PLAN);
      expect(runs.map((run) => run.status)).toStrictEqual(["failed", "failed"]);
      expect(String(firstOf(runs).concern)).toContain("pwsh is missing");
      expect(world.announcedRunIds()).toHaveLength(TWO);
      expect(world.errors()).toHaveLength(TWO);
    });
  },
);

it("keeps following a run when the liveness check itself throws", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    world.breakChecks();
    await world.round();
    expect(world.activeCount()).toBe(ONE);
    expect(world.errors()).toHaveLength(ONE);
  });
});

it("fails every pre-crash run and announces it before starting new work", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    seedOrphans(world);
    await world.start();
    expect(world.calls()).toStrictEqual(["announce", "wake", "announce", "wake"]);
    expect(world.store.listRuns(PLAN).map((run) => run.status)).toStrictEqual(["failed", "failed", "starting"]);
    expect(world.holders()).toBe(NONE);
    expect(world.announcedRunIds()).toStrictEqual([ORPHAN_ONE, ORPHAN_TWO]);
    await world.stop();
  });
});

it("runs another round when the minute timer fires and stops when told to", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await world.start();
    world.enqueue("alpha");
    expect(world.launched()).toHaveLength(NONE);
    world.fireTimer();
    await world.wake();
    expect(world.launched()).toHaveLength(ONE);
    await world.stop();
    world.enqueue("beta");
    await world.wake();
    expect(world.launched()).toHaveLength(ONE);
  });
});

it("starts work at once when woken, without waiting for the timer", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await world.start();
    world.enqueue("alpha");
    await world.wake();
    expect(world.launched()).toHaveLength(ONE);
    expect(world.sleepers()).toBe(ONE);
    await world.stop();
  });
});

it("reports a round that throws and carries on at the next wake", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await world.start();
    await endOneRun(world);
    world.failAnnouncements("kitchen database is busy");
    await world.wake();
    expect(world.errors()).toHaveLength(ONE);
    world.failAnnouncements(null);
    await world.wake();
    expect(world.announcedRunIds()).toHaveLength(ONE);
    await world.stop();
  });
});

it("rethrows ProcessCrash from startRun and checkRun without swallowing it", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.crashStarts();
    world.enqueue("alpha");
    await expect(world.round()).rejects.toThrow(ProcessCrash);
    expect(world.errors()).toHaveLength(NONE);
  });
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    world.crashChecks();
    await expect(world.round()).rejects.toThrow(ProcessCrash);
    expect(world.errors()).toHaveLength(NONE);
  });
});
