import { PLAN, approveAndHandOver, withRouterEnv } from "./plan-router-fixture.ts";
import { expect, it } from "vitest";
import type { RunId } from "../../plans/index.ts";
import { isRunId } from "../../plans/index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const MAX_RUNS = 3;
const STEP = "step-a";
const IMPLEMENTER_ROW = { role: "implementer", stepKey: STEP };

function runIdOf(raw: string): RunId {
  if (!isRunId(raw)) {
    throw new TypeError("bad run id in test");
  }
  return raw;
}

it("queues replacement work once after the earlier work for the same step ended", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    approveAndHandOver(env);
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([IMPLEMENTER_ROW]);
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([]);
    const runId = runIdOf("runreplacement001");
    env.plans.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId, token: "replacement-token-001" });
    env.plans.finishRun({ at: AT, concern: null, outcome: "failed", runId });
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([IMPLEMENTER_ROW]);
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([]);
    expect(env.plans.listWork(PLAN).map((work) => work.status)).toStrictEqual(["failed", "requested"]);
  });
});
