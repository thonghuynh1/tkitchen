import { AT, ONE, OWNER, ROUTER, TWO, doneState, movePlan, planState, run, step } from "./move-fixtures.ts";
import { expect, it, vi } from "vitest";
import type { Plan } from "../index.ts";

vi.setConfig({ testTimeout: 5000 });

it("lets the owner close a draft but not the router", () => {
  expect.hasAssertions();
  expect(movePlan(planState(), { kind: "close" }, OWNER).kind).toBe("done");
  expect(movePlan(planState(), { kind: "close" }, ROUTER).kind).toBe("refused");
});

it("lets the router close only once handed-over steps are done", () => {
  expect.hasAssertions();
  const plan = { approvedRev: ONE, handedOverRev: ONE, status: "approved" } satisfies Partial<Plan>;
  const handedSteps = [step("alpha")];
  const done = planState(plan, { handedSteps, stepRuns: [run("alpha", { status: "done", version: ONE })] });
  const closed = movePlan(done, { kind: "close" }, ROUTER);
  expect(closed.kind).toBe("done");
  expect(doneState(closed).plan.endedAt).toBe(AT);
  const pending = planState(plan, { handedSteps, stepRuns: [run("alpha")] });
  expect(movePlan(pending, { kind: "close" }, ROUTER).kind).toBe("refused");
});

it("refuses router close when the handed-over revision is not the latest approval", () => {
  expect.hasAssertions();
  const plan = { approvedRev: TWO, currentRev: TWO, handedOverRev: ONE, status: "approved" } satisfies Partial<Plan>;
  const olderHanded = planState(plan, { handedSteps: [], stepRuns: [run("alpha")] });
  expect(movePlan(olderHanded, { kind: "close" }, ROUTER).kind).toBe("refused");
  const olderDone = planState(plan, {
    handedSteps: [step("alpha")],
    stepRuns: [run("alpha", { status: "done", version: ONE })],
  });
  expect(movePlan(olderDone, { kind: "close" }, ROUTER).kind).toBe("refused");
  expect(movePlan(olderDone, { kind: "close" }, OWNER).kind).toBe("done");
});

it("closes by the router a handed-over revision with zero steps", () => {
  expect.hasAssertions();
  const state = planState({ approvedRev: ONE, handedOverRev: ONE, status: "approved" });
  const closed = movePlan(state, { kind: "close" }, ROUTER);
  expect(closed.kind).toBe("done");
  expect(doneState(closed).plan.status).toBe("closed");
});
