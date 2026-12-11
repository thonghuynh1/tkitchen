import { CARD, NONE, ONE, PLAN, THREE } from "./ids.ts";
import { expect, it } from "vitest";
import { PLAN_LOOP } from "../../plans/index.ts";
import type { World } from "./dispatcher-world.ts";
import { openWorld } from "./dispatcher-world.ts";

const STEP_MS = 1000;
const MINUTE_MS = 60_000;
const PID_BASE = 100;

async function inWorld(maxRuns: number, body: (world: World) => Promise<void>): Promise<void> {
  const world = await openWorld(maxRuns);
  try {
    await body(world);
  } finally {
    await world.close();
  }
}

async function failStep(world: World, step: string, pidOffset: number): Promise<void> {
  world.enqueue(step);
  await world.round();
  world.advanceMs(STEP_MS);
  world.kill(`pid-${String(PID_BASE + pidOffset)}`);
  await world.round();
}

async function failThreeSteps(world: World, prefix: string): Promise<void> {
  await failStep(world, `${prefix}-1`, NONE);
  await failStep(world, `${prefix}-2`, ONE);
  await failStep(world, `${prefix}-3`, ONE + ONE);
}

function lastRunId(world: World): NonNullable<ReturnType<World["store"]["listRuns"]>[number]>["id"] {
  const runs = world.store.listRuns(PLAN);
  const last = runs[runs.length - ONE];
  if (!last) {
    throw new Error("expected a run");
  }
  return last.id;
}

it("setup failure at exit pauses host, nothing starts after", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    const second = world.openCardPlan("card-second-0001", "plan-second-0001");
    world.enqueue("alpha");
    await world.round();
    world.advanceMs(STEP_MS);
    world.kill("pid-100", { errorText: "OpenAI API error (401): invalid api key", exitCode: ONE });
    world.enqueue("beta", { planId: second.planId });
    await world.round();
    expect(world.store.listActivePauses().map((pause) => pause.scope)).toStrictEqual(["host"]);
    expect(world.launched()).toStrictEqual(["work-alpha-0001"]);
  });
});

it("setup failure detected while running stops process and pauses host", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.enqueue("alpha");
    await world.round();
    world.advanceMs(STEP_MS);
    world.reportRunningError("pid-100", "OpenAI API error (401): Incorrect API key");
    world.enqueue("beta");
    await world.round();
    expect(world.stoppedHandles()).toStrictEqual(["pid-100"]);
    expect(world.store.listActivePauses().map((pause) => pause.scope)).toStrictEqual(["host"]);
    expect(world.launched()).toStrictEqual(["work-alpha-0001"]);
  });
});

it("launch rejection 'pi not found' pauses host before the next claim", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    world.failStartsWith("pi not found");
    world.enqueue("alpha");
    world.enqueue("beta");
    await world.round();
    expect(world.store.listActivePauses().map((pause) => pause.scope)).toStrictEqual(["host"]);
    expect(world.store.listRuns(PLAN)).toHaveLength(ONE);
    world.failStartsWith(null);
    await world.round();
    expect(world.launched()).toStrictEqual([]);
  });
});

it("three failures on card A pause A, card B still starts", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    const cardB = world.openCardPlan("card-b-0001", "plan-b-0001");
    await failThreeSteps(world, "fail");
    expect(world.store.listActivePauses(CARD).map((pause) => ({ key: pause.key, scope: pause.scope }))).toStrictEqual([
      { key: CARD, scope: "card" },
    ]);
    world.enqueue("fail-4");
    world.enqueue("other-card", { planId: cardB.planId });
    await world.round();
    expect(world.launched()).toContain("work-other-card-0001");
    expect(world.launched()).not.toContain("work-fail-4-0001");
  });
});

it("clean run resets consecutive failures on the card", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await failStep(world, "f1", NONE);
    await failStep(world, "f2", ONE);
    world.enqueue("clean-1");
    await world.round();
    world.advanceMs(STEP_MS);
    world.store.finishRun({ at: world.nowIso(), concern: null, outcome: "clean", runId: lastRunId(world) });
    await failStep(world, "f3", THREE);
    expect(world.store.listActivePauses(CARD)).toStrictEqual([]);
    expect(world.store.consecutiveCardFailures(CARD)).toBe(ONE);
  });
});

it("unpause clears pause and count", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await failThreeSteps(world, "u");
    world.advanceMs(STEP_MS);
    expect(world.store.liftPauses(CARD, world.nowIso())).toBe(true);
    expect(world.store.listActivePauses(CARD)).toStrictEqual([]);
    expect(world.store.consecutiveCardFailures(CARD)).toBe(NONE);
    world.enqueue("after-unpause");
    await world.round();
    expect(world.launched()).toContain("work-after-unpause-0001");
  });
});

async function advanceAndWake(world: World, ms: number): Promise<void> {
  world.advanceMs(ms);
  world.fireTimer();
  await world.wake();
}

it("30 min posts one note on the card", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await world.start();
    world.enqueue("long-note");
    await world.wake();
    await advanceAndWake(world, PLAN_LOOP.noteAfterMs);
    await advanceAndWake(world, MINUTE_MS);
    expect(world.notes().map((note) => note.cardId)).toStrictEqual([CARD]);
    await world.stop();
  });
});

it("2 h calls stopRun and counts as failure", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inWorld(THREE, async (world) => {
    await world.start();
    world.enqueue("long-stop");
    await world.wake();
    world.advanceMs(PLAN_LOOP.stopAfterMs);
    world.fireTimer();
    await world.wake();
    expect(world.stoppedHandles()).toStrictEqual(["pid-100"]);
    expect(world.store.listRuns(PLAN)[NONE]).toMatchObject({ outcome: "failed", status: "failed" });
    expect(world.store.consecutiveCardFailures(CARD)).toBe(ONE);
    await world.stop();
  });
});
