import type { Actor, Plan, PlanDraft, PlanId, PlanStepDraft } from "../index.ts";
import { applySave, checkSteps, isPlanId, planHash } from "../index.ts";
import { describe, expect, it } from "vitest";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const DENSE_STEP_COUNT = 48;
const ONE = 1;
const TWO = 2;
const ZERO = 0;
const OWNER: Actor = { id: userIdFromGithub(1), kind: "owner" };

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

function step(key: string, dependsOn: string[] = []): PlanStepDraft {
  return { dependsOn, key, repo: null, substeps: [], title: "Step " + key };
}

function draft(body: string, steps: PlanStepDraft[]): PlanDraft {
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

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash: null,
    currentRev: 0,
    endedAt: null,
    handedOverRev: null,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision: null,
    skipReason: null,
    status: "draft",
    ...overrides,
  };
}

describe(checkSteps, () => {
  it("names a bad key", () => {
    const errors = checkSteps([step("Bad_Key")]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Bad_Key");
  });

  it("names a duplicate key", () => {
    const errors = checkSteps([step("alpha"), step("alpha")]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("alpha");
  });

  it("names an unknown dependency", () => {
    const errors = checkSteps([step("alpha", ["missing"])]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("missing");
  });

  it("names a 2-step cycle", () => {
    const errors = checkSteps([step("alpha", ["beta"]), step("beta", ["alpha"])]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("alpha");
    expect(errors[0]).toContain("beta");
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
    const errors = checkSteps([step("alpha", ["beta"]), step("beta", ["gamma"]), step("gamma", ["alpha"])]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("gamma");
    const disconnected = checkSteps(DISCONNECTED_CYCLES);
    expect(disconnected).toContain("dependency cycle: alpha -> beta -> alpha");
    expect(disconnected).toContain("dependency cycle: gamma -> delta -> epsilon -> gamma");
  });

  it("accepts a valid list", () => {
    expect(checkSteps([step("alpha"), step("beta", ["alpha"]), step("gamma-x1", ["alpha", "beta"])])).toEqual([]);
    expect(checkSteps([])).toEqual([]);
  });
});

describe(planHash, () => {
  it("ignores JSON key order", () => {
    const left: PlanDraft = {
      body: "Body",
      steps: [{ dependsOn: [], key: "alpha", repo: "repo", substeps: ["one"], title: "Alpha" }],
    };
    const right: PlanDraft = {
      body: "Body",
      steps: [{ substeps: ["one"], dependsOn: [], repo: "repo", title: "Alpha", key: "alpha" }],
    };
    expect(planHash(left)).toBe(planHash(right));
    expect(planHash(left)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes with step order", () => {
    const ordered = draft("Body", [step("alpha"), step("beta")]);
    const swapped = draft("Body", [step("beta"), step("alpha")]);
    expect(planHash(ordered)).not.toBe(planHash(swapped));
  });
});

describe(applySave, () => {
  it("creates revision 1 on rev 0 with base 0", () => {
    const plan = makePlan();
    const outcome = applySave(plan, {
      at: AT,
      baseRev: 0,
      by: OWNER,
      draft: draft("First", [step("alpha")]),
      incorporates: [],
      planId: plan.id,
    });
    expect(outcome).toMatchObject({ kind: "created", rev: 1 });
    if (outcome.kind !== "created" || outcome.next === undefined) {
      throw new Error("expected created with next");
    }
    expect(outcome.next.status).toBe("draft");
    expect(outcome.next.currentRev).toBe(1);
    expect(outcome.next.currentHash).toBe(planHash(draft("First", [step("alpha")])));
    expect(outcome.next.revision).toEqual(draft("First", [step("alpha")]));
  });

  it("returns conflict for a stale base", () => {
    const first = draft("First", [step("alpha")]);
    const plan = makePlan({ currentHash: planHash(first), currentRev: 1, revision: first });
    expect(
      applySave(plan, { at: AT, baseRev: 0, by: OWNER, draft: draft("Other", []), incorporates: [], planId: plan.id }),
    ).toEqual({ currentRev: 1, kind: "conflict" });
  });

  it("returns unchanged for the same hash", () => {
    const first = draft("First", [step("alpha")]);
    const plan = makePlan({ currentHash: planHash(first), currentRev: 1, revision: first });
    expect(applySave(plan, { at: AT, baseRev: 1, by: OWNER, draft: first, incorporates: [], planId: plan.id })).toEqual(
      { kind: "unchanged", rev: 1 },
    );
  });

  it("returns a new hash from approved to draft and keeps approved_rev", () => {
    const first = draft("First", [step("alpha")]);
    const plan = makePlan({
      approvedRev: 2,
      currentHash: planHash(first),
      currentRev: 2,
      handedOverRev: 2,
      revision: first,
      status: "approved",
    });
    const outcome = applySave(plan, {
      at: AT,
      baseRev: 2,
      by: OWNER,
      draft: draft("Second", [step("alpha"), step("beta", ["alpha"])]),
      incorporates: [],
      planId: plan.id,
    });
    expect(outcome).toMatchObject({ kind: "created", rev: 3 });
    if (outcome.kind !== "created" || outcome.next === undefined) {
      throw new Error("expected created with next");
    }
    expect(outcome.next.status).toBe("draft");
    expect(outcome.next.approvedRev).toBe(2);
    expect(outcome.next.handedOverRev).toBe(2);
  });

  it("refuses a save on closed and on skipped", () => {
    for (const status of ["closed", "skipped"] as const) {
      const plan = makePlan({
        endedAt: AT,
        skipReason: status === "skipped" ? "not needed" : null,
        status,
      });
      const outcome = applySave(plan, {
        at: AT,
        baseRev: 0,
        by: OWNER,
        draft: draft("First", []),
        incorporates: [],
        planId: plan.id,
      });
      expect(outcome.kind).toBe("refused");
    }
  });

  it("returns invalid with every step error", () => {
    const plan = makePlan();
    const outcome = applySave(plan, {
      at: AT,
      baseRev: 0,
      by: OWNER,
      draft: draft("First", [step("Bad"), step("alpha", ["missing"])]),
      incorporates: [],
      planId: plan.id,
    });
    expect(outcome.kind).toBe("invalid");
    if (outcome.kind !== "invalid") {
      throw new Error("expected invalid");
    }
    expect(outcome.errors).toHaveLength(2);
  });
});
