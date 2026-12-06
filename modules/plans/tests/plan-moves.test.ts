import {
  AT,
  ONE,
  OTHER,
  OTHER_SESSION,
  OWNER,
  ROUTER,
  TWO,
  ZERO,
  createdPlan,
  doneState,
  makePlan,
  makeState,
  movePlan,
  planState,
  step,
} from "./move-fixtures.ts";
import { expect, it, vi } from "vitest";
import type { PlanStatus } from "../index.ts";
import { applySave } from "../index.ts";

vi.setConfig({ testTimeout: 5000 });

const APPROVAL_STATUSES: readonly PlanStatus[] = ["pending_approval", "approved"];

it("submits from draft by the router", () => {
  expect.hasAssertions();
  const submitted = movePlan(planState(), { kind: "submit" }, ROUTER);
  expect(submitted.kind).toBe("done");
  expect(doneState(submitted).plan.status).toBe("pending_approval");
});

it("approves the submitted revision as owner and records the decision", () => {
  expect.hasAssertions();
  const submitted = doneState(movePlan(planState(), { kind: "submit" }, ROUTER));
  const approved = movePlan(submitted, { kind: "approve", rev: ONE }, OWNER);
  expect(approved.kind).toBe("done");
  const state = doneState(approved);
  expect(state.plan.status).toBe("approved");
  expect(state.plan.approvedRev).toBe(ONE);
  expect(state.decisions.map((decision) => decision.kind)).toStrictEqual(["approve"]);
  expect(state.plan.approvedRev).toBe(state.plan.currentRev);
});

it("hands over the approved revision as owner without changing the approval", () => {
  expect.hasAssertions();
  const submitted = doneState(movePlan(planState(), { kind: "submit" }, ROUTER));
  const approved = doneState(movePlan(submitted, { kind: "approve", rev: ONE }, OWNER));
  const handed = movePlan(approved, { kind: "hand_over", rev: ONE }, OWNER);
  expect(handed.kind).toBe("done");
  const state = doneState(handed);
  expect(state.plan.handedOverRev).toBe(ONE);
  expect(state.plan.approvedRev).toBe(state.plan.currentRev);
});

it("refuses submit with no revision, an open question, a rejected revision or a non-router actor", () => {
  expect.hasAssertions();
  const empty = makeState(makePlan(null));
  expect(movePlan(empty, { kind: "submit" }, ROUTER).kind).toBe("refused");
  const withQuestion = doneState(movePlan(planState(), { kind: "question", options: ["a"], text: "Which?" }, OWNER));
  expect(movePlan(withQuestion, { kind: "submit" }, ROUTER).kind).toBe("refused");
  const rejected = planState(
    {},
    {
      decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: ONE, seq: ONE }],
    },
  );
  expect(movePlan(rejected, { kind: "submit" }, ROUTER).kind).toBe("refused");
  expect(movePlan(planState(), { kind: "submit" }, OWNER).kind).toBe("refused");
});

it("refuses submit for a not_ready revision unless the owner forces it", () => {
  expect.hasAssertions();
  const notReady = planState(
    {},
    {
      validations: [{ at: AT, concerns: "no", rev: ONE, session: OTHER_SESSION, verdict: "not_ready" }],
    },
  );
  expect(movePlan(notReady, { kind: "submit" }, ROUTER).kind).toBe("refused");
  const forced = doneState(movePlan(notReady, { kind: "force_submit" }, OWNER));
  expect(movePlan(forced, { kind: "submit" }, ROUTER).kind).toBe("done");
});

it("refuses owner arrows for non-owners", () => {
  expect.hasAssertions();
  const pending = planState({ status: "pending_approval" });
  expect(movePlan(pending, { kind: "approve", rev: ONE }, ROUTER).kind).toBe("refused");
  expect(movePlan(pending, { kind: "reject", rev: ONE }, OTHER).kind).toBe("refused");
  expect(movePlan(pending, { kind: "hand_over", rev: ONE }, ROUTER).kind).toBe("refused");
  expect(movePlan(pending, { kind: "close" }, OTHER).kind).toBe("refused");
});

it("rejects back to draft, records the revision and blocks resubmission", () => {
  expect.hasAssertions();
  const pending = planState({ status: "pending_approval" });
  const rejected = doneState(movePlan(pending, { kind: "reject", rev: ONE }, OWNER));
  expect(rejected.plan.status).toBe("draft");
  expect(rejected.decisions[ZERO]).toMatchObject({ kind: "reject", rev: ONE });
  expect(movePlan(rejected, { kind: "submit" }, ROUTER).kind).toBe("refused");
});

it.each(APPROVAL_STATUSES)("saves from %s back to draft keeping approved and handed revisions", (status) => {
  expect.hasAssertions();
  const { plan } = planState({ approvedRev: ONE, handedOverRev: ONE, status });
  const outcome = applySave(plan, {
    at: AT,
    baseRev: ONE,
    by: OWNER,
    draft: { body: "Next", steps: [step("alpha")] },
    incorporates: [],
    planId: plan.id,
  });
  expect(outcome.kind).toBe("created");
  const next = createdPlan(outcome);
  expect(next.status).toBe("draft");
  expect(next.approvedRev).toBe(ONE);
  expect(next.handedOverRev).toBe(ONE);
});

it("lets the owner skip from draft with a reason", () => {
  expect.hasAssertions();
  const skipped = movePlan(planState(), { kind: "skip", reason: "not needed" }, OWNER);
  expect(skipped.kind).toBe("done");
  const { plan } = doneState(skipped);
  expect(plan.status).toBe("skipped");
  expect(plan.skipReason).toBe("not needed");
  expect(plan.endedAt).toBe(AT);
});

it("refuses to skip from draft without a reason or as the router", () => {
  expect.hasAssertions();
  expect(movePlan(planState(), { kind: "skip", reason: "" }, OWNER).kind).toBe("refused");
  expect(movePlan(planState(), { kind: "skip", reason: "x" }, ROUTER).kind).toBe("refused");
});

it.each(APPROVAL_STATUSES)("refuses to skip from %s", (status) => {
  expect.hasAssertions();
  const state = planState({ status });
  expect(movePlan(state, { kind: "skip", reason: "x" }, OWNER).kind).toBe("refused");
});

it("rejects stale owner approval and rejection revisions and refuses a router approval", () => {
  expect.hasAssertions();
  const pending = planState({ currentRev: TWO, status: "pending_approval" });
  expect(movePlan(pending, { kind: "approve", rev: ONE }, OWNER)).toStrictEqual({ kind: "stale", version: TWO });
  expect(movePlan(pending, { kind: "reject", rev: ONE }, OWNER)).toStrictEqual({ kind: "stale", version: TWO });
  expect(movePlan(pending, { kind: "approve", rev: ONE }, ROUTER).kind).toBe("refused");
  expect(movePlan(pending, { kind: "approve", rev: TWO }, OWNER).kind).toBe("done");
});

it("rejects a stale hand-over revision", () => {
  expect.hasAssertions();
  const approved = planState({ approvedRev: TWO, currentRev: TWO, status: "approved" });
  expect(movePlan(approved, { kind: "hand_over", rev: ONE }, OWNER)).toStrictEqual({ kind: "stale", version: TWO });
});
