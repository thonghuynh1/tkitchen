import {
  AGENT,
  AGENT_SESSION,
  AT,
  ENDED_PLANS,
  ONE,
  OWNER,
  ROUTER,
  THREE,
  TWO,
  ZERO,
  doneState,
  makePlan,
  makeState,
  run,
  sessionId,
  step,
} from "./move-fixtures.ts";
import type { Actor, PlanLifecycle, StepAction, StepRun } from "../index.ts";
import { expect, it, vi } from "vitest";
import type { EndedPlan } from "./move-fixtures.ts";
import { applyStepAction } from "../index.ts";

vi.setConfig({ testTimeout: 5000 });

const REVIEWER_SESSION = sessionId("reviewersession01");
const REVIEWER: Actor = { kind: "agent", sessionId: REVIEWER_SESSION };
const PR_URL = "https://example.invalid/pr/1";
const FOUR = 4;
const FIVE = 5;

type Outcome = ReturnType<typeof applyStepAction>;

interface StepMove {
  readonly by: Actor;
  readonly key: string;
  readonly expectedVersion?: number;
}

function handedState(runs: readonly StepRun[]): PlanLifecycle {
  const draft = { body: "Body", steps: [step("alpha"), step("beta", ["alpha"])] };
  const plan = makePlan(draft, { approvedRev: ONE, handedOverRev: ONE, status: "approved" });
  return makeState(plan, { currentWrittenBySession: null, handedSteps: draft.steps, stepRuns: runs });
}

function actOn(state: PlanLifecycle, action: StepAction, move: StepMove): Outcome {
  const { by, expectedVersion, key } = move;
  const found = state.stepRuns.find((item) => item.key === key);
  let version = ZERO;
  if (found) {
    ({ version } = found);
  }
  return applyStepAction(state, { action, by, expectedVersion: expectedVersion ?? version, key });
}

function act(state: PlanLifecycle, action: StepAction, by: Actor): Outcome {
  return actOn(state, action, { by, key: "alpha" });
}

function runOf(state: PlanLifecycle, key: string): StepRun {
  const found = state.stepRuns.find((item) => item.key === key);
  if (!found) {
    throw new Error("missing run");
  }
  return found;
}

function initialState(): PlanLifecycle {
  return handedState([run("alpha"), run("beta")]);
}

function inReview(state: PlanLifecycle): PlanLifecycle {
  const submitted = doneState(act(state, { kind: "submit_for_review", prUrl: PR_URL }, AGENT));
  return doneState(act(submitted, { kind: "review_start" }, REVIEWER));
}

function changesRequested(): PlanLifecycle {
  const started = doneState(act(initialState(), { kind: "start" }, AGENT));
  return doneState(act(inReview(started), { kind: "request_changes" }, REVIEWER));
}

it("blocks a dependent step, starts its prerequisite and requires a PR URL", () => {
  expect.hasAssertions();
  const state = initialState();
  expect(actOn(state, { kind: "start" }, { by: AGENT, key: "beta" }).kind).toBe("refused");
  const started = doneState(act(state, { kind: "start" }, AGENT));
  expect(runOf(started, "alpha")).toMatchObject({ session: AGENT_SESSION, status: "in_progress", version: ONE });
  expect(act(started, { kind: "submit_for_review", prUrl: "" }, AGENT).kind).toBe("refused");
});

it("records the reviewer and their change request", () => {
  expect.hasAssertions();
  const started = doneState(act(initialState(), { kind: "start" }, AGENT));
  const reviewing = inReview(started);
  expect(runOf(reviewing, "alpha").reviewSession).toBe(REVIEWER_SESSION);
  const changed = doneState(act(reviewing, { kind: "request_changes" }, REVIEWER));
  expect(runOf(changed, "alpha")).toMatchObject({ status: "changes_requested", verdicts: ONE });
});

it("approves a reworked step, lets the router merge it and unblocks its dependent", () => {
  expect.hasAssertions();
  const reworked = doneState(act(changesRequested(), { kind: "rework" }, AGENT));
  const approved = doneState(act(inReview(reworked), { kind: "approve_review" }, REVIEWER));
  expect(runOf(approved, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: TWO });
  expect(act(approved, { kind: "merged" }, AGENT).kind).toBe("refused");
  const merged = doneState(act(approved, { kind: "merged" }, ROUTER));
  expect(runOf(merged, "alpha").status).toBe("done");
  const started = doneState(actOn(merged, { kind: "start" }, { by: AGENT, key: "beta" }));
  expect(runOf(started, "beta").status).toBe("in_progress");
});

function heldForRework(): PlanLifecycle {
  return handedState([
    run("alpha", {
      reviewSession: REVIEWER_SESSION,
      session: AGENT_SESSION,
      status: "changes_requested",
      verdicts: ONE,
      version: FOUR,
    }),
  ]);
}

const THIRD_AGENT: Actor = { kind: "agent", sessionId: sessionId("agentsession00003") };

it.each([
  { by: REVIEWER, role: "reviewer" },
  { by: THIRD_AGENT, role: "third agent" },
  { by: ROUTER, role: "router" },
  { by: OWNER, role: "owner" },
])("refuses rework by the $role when the implementer still holds the step", ({ by }: { readonly by: Actor }) => {
  expect.hasAssertions();
  expect(act(heldForRework(), { kind: "rework" }, by).kind).toBe("refused");
});

it("lets the session holding a changes_requested step rework it", () => {
  expect.hasAssertions();
  const reworked = doneState(act(heldForRework(), { kind: "rework" }, AGENT));
  expect(runOf(reworked, "alpha")).toMatchObject({ session: AGENT_SESSION, status: "in_progress", version: FIVE });
});

it("refuses a self-review", () => {
  expect.hasAssertions();
  const state = handedState([run("alpha", { session: AGENT_SESSION, status: "ready_for_review", version: TWO })]);
  expect(act(state, { kind: "review_start" }, AGENT).kind).toBe("refused");
});

it("sends the third verdict to awaiting_merge and feedback resets verdicts", () => {
  expect.hasAssertions();
  let state = handedState([
    run("alpha", {
      reviewSession: REVIEWER_SESSION,
      session: AGENT_SESSION,
      status: "in_review",
      verdicts: TWO,
      version: THREE,
    }),
  ]);
  state = doneState(act(state, { kind: "request_changes" }, REVIEWER));
  expect(runOf(state, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: THREE });
  state = doneState(act(state, { kind: "feedback" }, ROUTER));
  expect(runOf(state, "alpha")).toMatchObject({ status: "changes_requested", verdicts: ZERO });
  const reviewing = handedState([
    run("alpha", {
      reviewSession: REVIEWER_SESSION,
      session: AGENT_SESSION,
      status: "in_review",
      verdicts: ZERO,
      version: ONE,
    }),
  ]);
  const commented = doneState(act(reviewing, { kind: "comment_review" }, REVIEWER));
  expect(runOf(commented, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: ONE });
});

it("counts agent releases to failed and does not count an owner release", () => {
  expect.hasAssertions();
  let state = handedState([
    run("alpha", { releases: TWO, session: AGENT_SESSION, status: "in_progress", version: ONE }),
  ]);
  state = doneState(act(state, { kind: "release" }, AGENT));
  expect(runOf(state, "alpha")).toMatchObject({ releases: THREE, status: "failed" });
  expect(act(state, { kind: "retry" }, AGENT).kind).toBe("refused");
  state = doneState(act(state, { kind: "retry" }, OWNER));
  expect(runOf(state, "alpha")).toMatchObject({ releases: ZERO, status: "in_progress" });
  state = doneState(act(state, { kind: "release" }, OWNER));
  expect(runOf(state, "alpha")).toMatchObject({ releases: ZERO, status: "pending" });
});

it("fails an in-progress step and refuses steps outside the handed-over revision", () => {
  expect.hasAssertions();
  const started = handedState([run("alpha", { session: AGENT_SESSION, status: "in_progress", version: ONE })]);
  const state = doneState(act(started, { kind: "fail" }, AGENT));
  expect(runOf(state, "alpha").status).toBe("failed");
  expect(actOn(state, { kind: "start" }, { by: AGENT, key: "missing" }).kind).toBe("refused");
});

it("refuses verdicts from the implementer and any session but the reviewer", () => {
  expect.hasAssertions();
  const state = handedState([
    run("alpha", {
      reviewSession: REVIEWER_SESSION,
      session: AGENT_SESSION,
      status: "in_review",
      version: THREE,
    }),
  ]);
  expect(act(state, { kind: "approve_review" }, AGENT).kind).toBe("refused");
  expect(act(state, { kind: "request_changes" }, AGENT).kind).toBe("refused");
  const approved = doneState(act(state, { kind: "approve_review" }, REVIEWER));
  expect(runOf(approved, "alpha").status).toBe("awaiting_merge");
});

it("refuses submit, fail and release from a session that does not hold the step", () => {
  expect.hasAssertions();
  const state = handedState([run("alpha", { session: AGENT_SESSION, status: "in_progress", version: ONE })]);
  expect(act(state, { kind: "submit_for_review", prUrl: PR_URL }, REVIEWER).kind).toBe("refused");
  expect(act(state, { kind: "fail" }, REVIEWER).kind).toBe("refused");
  expect(act(state, { kind: "release" }, REVIEWER).kind).toBe("refused");
  const released = doneState(act(state, { kind: "release" }, AGENT));
  expect(runOf(released, "alpha")).toMatchObject({ releases: ONE, status: "pending" });
});

it.each(ENDED_PLANS)("refuses step moves on a $status plan", ({ skipReason, status }: EndedPlan) => {
  expect.hasAssertions();
  const base = handedState([run("alpha")]);
  const state = { ...base, plan: { ...base.plan, endedAt: AT, skipReason, status } };
  expect(act(state, { kind: "start" }, AGENT).kind).toBe("refused");
});

it("returns stale for a mismatched version and changes nothing", () => {
  expect.hasAssertions();
  const state = handedState([run("alpha", { version: FOUR })]);
  const outcome = actOn(state, { kind: "start" }, { by: AGENT, expectedVersion: THREE, key: "alpha" });
  expect(outcome).toStrictEqual({ kind: "stale", version: FOUR });
  expect(runOf(state, "alpha")).toMatchObject({ status: "pending", version: FOUR });
});

function awaitingRework(): PlanLifecycle {
  return handedState([run("alpha", { status: "changes_requested", verdicts: ONE, version: FOUR })]);
}

it("lets an agent take the hold of an unheld changes_requested step and then rework it", () => {
  expect.hasAssertions();
  const taken = doneState(act(awaitingRework(), { kind: "start" }, AGENT));
  expect(runOf(taken, "alpha")).toMatchObject({ session: AGENT_SESSION, status: "changes_requested", version: FIVE });
  const reworked = doneState(act(taken, { kind: "rework" }, AGENT));
  expect(runOf(reworked, "alpha")).toMatchObject({ session: AGENT_SESSION, status: "in_progress" });
});

it("refuses to take a changes_requested step that another session holds", () => {
  expect.hasAssertions();
  expect(act(heldForRework(), { kind: "start" }, THIRD_AGENT).kind).toBe("refused");
  expect(act(awaitingRework(), { kind: "start" }, ROUTER).kind).toBe("refused");
});
