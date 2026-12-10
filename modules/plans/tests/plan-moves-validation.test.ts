import {
  AT,
  ONE,
  OTHER,
  OTHER_SESSION,
  OWNER,
  ROUTER,
  THREE,
  TWO,
  WRITER,
  ZERO,
  doneState,
  movePlan,
  planState,
} from "./move-fixtures.ts";
import type { PlanAction, PlanDecision, PlanLifecycle, PlanValidation } from "../index.ts";
import { expect, it, vi } from "vitest";
import { escalationDue } from "../index.ts";

vi.setConfig({ testTimeout: 5000 });

const FOUR = 4;
const FIVE = 5;
const SIX = 6;

function notReady(rev: number): PlanValidation {
  return {
    at: AT,
    findings: [{ addressedRev: null, ignoredReason: null, level: "blocker", number: ONE, rev, text: "no" }],
    rev,
    session: OTHER_SESSION,
    verdict: "not_ready",
  };
}

function escalationState(): PlanLifecycle {
  return planState({ currentRev: THREE }, { validations: [ONE, TWO, THREE].map((rev) => notReady(rev)) });
}

it("makes decide_escalation due after three consecutive not_ready revisions, but not before", () => {
  expect.hasAssertions();
  const state = escalationState();
  expect(escalationDue(state)).toBe(true);
  expect(movePlan(state, { decision: "submit", kind: "decide_escalation" }, ROUTER).kind).toBe("refused");
  expect(escalationDue(planState())).toBe(false);
  expect(movePlan(planState(), { decision: "revise", kind: "decide_escalation" }, OWNER).kind).toBe("refused");
});

it("records the owner's escalation revise decision, clears the escalation and refuses submit while blocked", () => {
  expect.hasAssertions();
  expect(movePlan(escalationState(), { decision: "submit", kind: "decide_escalation" }, OWNER).kind).toBe("refused");
  const decided = movePlan(escalationState(), { decision: "revise", kind: "decide_escalation" }, OWNER);
  expect(decided.kind).toBe("done");
  const next = doneState(decided);
  expect(escalationDue(next)).toBe(false);
  expect(next.decisions[ZERO]).toMatchObject({ kind: "decide_escalation", reason: "revise", rev: THREE });
  expect(movePlan(next, { kind: "submit" }, ROUTER).kind).toBe("refused");
});

it("does not re-escalate until three new consecutive not_ready revisions follow an owner decision", () => {
  expect.hasAssertions();
  const decision: PlanDecision = {
    at: AT,
    by: "github:1",
    kind: "decide_escalation",
    reason: "revise",
    rev: THREE,
    seq: ONE,
  };
  const decided = planState(
    { currentRev: FOUR },
    { decisions: [decision], validations: [ONE, TWO, THREE, FOUR].map((rev) => notReady(rev)) },
  );
  expect(escalationDue(decided)).toBe(false);
  expect(movePlan(decided, { decision: "revise", kind: "decide_escalation" }, OWNER).kind).toBe("refused");
  expect(movePlan(decided, { kind: "submit" }, ROUTER).kind).toBe("refused");
  const freshStreak = planState(
    { currentRev: SIX },
    { decisions: [decision], validations: [FOUR, FIVE, SIX].map((rev) => notReady(rev)) },
  );
  expect(escalationDue(freshStreak)).toBe(true);
});

it("refuses validation by the writing session and records another session once", () => {
  expect.hasAssertions();
  const action = { findings: [], kind: "validate", rev: ONE } satisfies PlanAction;
  expect(movePlan(planState(), action, WRITER).kind).toBe("refused");
  expect(movePlan(planState(), action, OWNER).kind).toBe("refused");
  const validated = movePlan(planState(), action, OTHER);
  expect(validated.kind).toBe("done");
  const next = doneState(validated);
  expect(next.validations).toHaveLength(ONE);
  expect(movePlan(next, action, OTHER).kind).toBe("refused");
});

it("rejects validation of a stale revision and accepts validation of the current one", () => {
  expect.hasAssertions();
  const draft = planState({ currentRev: TWO });
  expect(movePlan(draft, { findings: [], kind: "validate", rev: ONE }, OTHER)).toStrictEqual({
    kind: "stale",
    version: TWO,
  });
  expect(movePlan(draft, { findings: [], kind: "validate", rev: TWO }, OTHER).kind).toBe("done");
});
