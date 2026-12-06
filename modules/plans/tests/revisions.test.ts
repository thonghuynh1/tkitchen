import { AT, ENDED_PLANS, ONE, OWNER, THREE, TWO, ZERO, createdPlan, makePlan, step } from "./move-fixtures.ts";
import type { ApplySaveOutcome, PlanDraft, PlanStepDraft } from "../index.ts";
import { applySave, checkSteps, planHash } from "../index.ts";
import { expect, it, vi } from "vitest";
import type { EndedPlan } from "./move-fixtures.ts";

vi.setConfig({ testTimeout: 5000 });

const DENSE_STEP_COUNT = 48;

function draft(body: string, steps: readonly PlanStepDraft[]): PlanDraft {
  return { body, steps };
}

const DISCONNECTED_CYCLES: PlanStepDraft[] = [
  step("alpha", ["beta"]),
  step("beta", ["alpha"]),
  step("gamma", ["delta"]),
  step("delta", ["epsilon"]),
  step("epsilon", ["gamma"]),
];

const OVERLAPPING_CYCLES: PlanStepDraft[] = [
  step("alpha", ["beta", "gamma"]),
  step("beta", ["alpha"]),
  step("gamma", ["beta"]),
];

function denseDependsOn(index: number): string[] {
  if (index === ZERO) {
    return [`step-${DENSE_STEP_COUNT - ONE}`];
  }
  if (index === ONE) {
    return ["step-0"];
  }
  return [`step-${index - ONE}`, `step-${index - TWO}`];
}

function denseCyclicSteps(): PlanStepDraft[] {
  const steps: PlanStepDraft[] = [];
  let position = ZERO;
  while (position < DENSE_STEP_COUNT) {
    const index = DENSE_STEP_COUNT - ONE - position;
    steps.push(step(`step-${index}`, denseDependsOn(index)));
    position += ONE;
  }
  return steps;
}

function denseCycleOutcome(): boolean {
  const steps = denseCyclicSteps();
  const errors = checkSteps(steps);
  const named = errors.join("\n");
  const deps = steps.reduce((sum, item) => sum + item.dependsOn.length, ZERO);
  return errors.length > ZERO && errors.length <= deps && steps.every((item) => named.includes(item.key));
}

function invalidErrors(outcome: ApplySaveOutcome): readonly string[] {
  if (outcome.kind !== "invalid") {
    throw new Error("expected invalid");
  }
  return outcome.errors;
}

it("names a bad key", () => {
  expect.hasAssertions();
  const errors = checkSteps([step("Bad_Key")]);
  expect(errors).toHaveLength(ONE);
  expect(errors[ZERO]).toContain("Bad_Key");
});

it("names a duplicate key", () => {
  expect.hasAssertions();
  const errors = checkSteps([step("alpha"), step("alpha")]);
  expect(errors).toHaveLength(ONE);
  expect(errors[ZERO]).toContain("alpha");
});

it("names an unknown dependency", () => {
  expect.hasAssertions();
  const errors = checkSteps([step("alpha", ["missing"])]);
  expect(errors).toHaveLength(ONE);
  expect(errors[ZERO]).toContain("missing");
});

it("names a 2-step cycle", () => {
  expect.hasAssertions();
  const errors = checkSteps([step("alpha", ["beta"]), step("beta", ["alpha"])]);
  expect(errors).toHaveLength(ONE);
  expect(errors[ZERO]).toContain("alpha");
  expect(errors[ZERO]).toContain("beta");
  const overlapping = checkSteps(OVERLAPPING_CYCLES);
  expect(overlapping).toStrictEqual(
    expect.arrayContaining([
      "dependency cycle: alpha -> beta -> alpha",
      "dependency cycle: alpha -> gamma -> beta -> alpha",
    ]),
  );
  expect(denseCycleOutcome()).toBe(true);
});

it("names a 3-step cycle", () => {
  expect.hasAssertions();
  const errors = checkSteps([step("alpha", ["beta"]), step("beta", ["gamma"]), step("gamma", ["alpha"])]);
  expect(errors).toHaveLength(ONE);
  expect(errors[ZERO]).toContain("gamma");
  const disconnected = checkSteps(DISCONNECTED_CYCLES);
  expect(disconnected).toContain("dependency cycle: alpha -> beta -> alpha");
  expect(disconnected).toContain("dependency cycle: gamma -> delta -> epsilon -> gamma");
});

it("accepts a valid list", () => {
  expect.hasAssertions();
  expect(checkSteps([step("alpha"), step("beta", ["alpha"]), step("gamma-x1", ["alpha", "beta"])])).toStrictEqual([]);
  expect(checkSteps([])).toStrictEqual([]);
});

it("ignores JSON key order", () => {
  expect.hasAssertions();
  const left: PlanDraft = {
    body: "Body",
    steps: [{ dependsOn: [], key: "alpha", repo: "repo", substeps: ["one"], title: "Alpha" }],
  };
  const notes = { substeps: ["one"] };
  const right: PlanDraft = {
    body: "Body",
    steps: [{ ...notes, dependsOn: [], key: "alpha", repo: "repo", title: "Alpha" }],
  };
  expect(planHash(left)).toBe(planHash(right));
  expect(planHash(left)).toMatch(/^[0-9a-f]{64}$/u);
});

it("changes with step order", () => {
  expect.hasAssertions();
  const ordered = draft("Body", [step("alpha"), step("beta")]);
  const swapped = draft("Body", [step("beta"), step("alpha")]);
  expect(planHash(ordered)).not.toBe(planHash(swapped));
});

it("creates revision 1 on rev 0 with base 0", () => {
  expect.hasAssertions();
  const plan = makePlan(null);
  const outcome = applySave(plan, {
    at: AT,
    baseRev: ZERO,
    by: OWNER,
    draft: draft("First", [step("alpha")]),
    incorporates: [],
    planId: plan.id,
  });
  expect(outcome).toMatchObject({ kind: "created", rev: ONE });
  const next = createdPlan(outcome);
  expect(next.status).toBe("draft");
  expect(next.currentRev).toBe(ONE);
  const first = draft("First", [step("alpha")]);
  expect(next.currentHash).toBe(planHash(first));
  expect(next.revision).toStrictEqual(first);
});

it("returns conflict for a stale base", () => {
  expect.hasAssertions();
  const first = draft("First", [step("alpha")]);
  const plan = makePlan(first);
  expect(
    applySave(plan, { at: AT, baseRev: ZERO, by: OWNER, draft: draft("Other", []), incorporates: [], planId: plan.id }),
  ).toStrictEqual({ currentRev: ONE, kind: "conflict" });
});

it("returns unchanged for the same hash", () => {
  expect.hasAssertions();
  const first = draft("First", [step("alpha")]);
  const plan = makePlan(first);
  expect(
    applySave(plan, { at: AT, baseRev: ONE, by: OWNER, draft: first, incorporates: [], planId: plan.id }),
  ).toStrictEqual({ kind: "unchanged", rev: ONE });
});

it("returns a new hash from approved to draft and keeps approved_rev", () => {
  expect.hasAssertions();
  const first = draft("First", [step("alpha")]);
  const plan = makePlan(first, {
    approvedRev: TWO,
    currentRev: TWO,
    handedOverRev: TWO,
    status: "approved",
  });
  const outcome = applySave(plan, {
    at: AT,
    baseRev: TWO,
    by: OWNER,
    draft: draft("Second", [step("alpha"), step("beta", ["alpha"])]),
    incorporates: [],
    planId: plan.id,
  });
  expect(outcome).toMatchObject({ kind: "created", rev: THREE });
  const next = createdPlan(outcome);
  expect(next.status).toBe("draft");
  expect(next.approvedRev).toBe(TWO);
  expect(next.handedOverRev).toBe(TWO);
});

it.each(ENDED_PLANS)("refuses a save on a $status plan", ({ skipReason, status }: EndedPlan) => {
  expect.hasAssertions();
  const plan = makePlan(null, { endedAt: AT, skipReason, status });
  const outcome = applySave(plan, {
    at: AT,
    baseRev: ZERO,
    by: OWNER,
    draft: draft("First", []),
    incorporates: [],
    planId: plan.id,
  });
  expect(outcome.kind).toBe("refused");
});

it("returns invalid with every step error", () => {
  expect.hasAssertions();
  const plan = makePlan(null);
  const outcome = applySave(plan, {
    at: AT,
    baseRev: ZERO,
    by: OWNER,
    draft: draft("First", [step("Bad"), step("alpha", ["missing"])]),
    incorporates: [],
    planId: plan.id,
  });
  expect(outcome.kind).toBe("invalid");
  expect(invalidErrors(outcome)).toHaveLength(TWO);
});
