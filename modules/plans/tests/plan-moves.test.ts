import type { Actor, Plan, PlanId, PlanLifecycle, PlanStepDraft } from "../index.ts";
import { applyPlanAction, applySave, escalationDue, isPlanId, planHash } from "../index.ts";
import { describe, expect, it } from "vitest";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { SessionId } from "../../identities/index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const OWNER: Actor = { id: userIdFromGithub(1), kind: "owner" };
const ROUTER: Actor = { kind: "router" };

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const WRITER: Actor = { kind: "agent", sessionId: sessionId("writersession001") };
const OTHER: Actor = { kind: "agent", sessionId: sessionId("othersession0001") };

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

function makePlan(overrides: Partial<Plan> = {}): Plan {
  const draft = { body: "Body", steps: [step("alpha")] };
  return {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash: planHash(draft),
    currentRev: 1,
    endedAt: null,
    handedOverRev: null,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision: draft,
    skipReason: null,
    status: "draft",
    ...overrides,
  };
}

function makeState(overrides: Partial<PlanLifecycle> = {}): PlanLifecycle {
  return {
    currentWrittenBySession: "writersession001",
    decisions: [],
    handedSteps: [],
    plan: makePlan(),
    questions: [],
    stepRuns: [],
    validations: [],
    ...overrides,
  };
}

function act(state: PlanLifecycle, action: Parameters<typeof applyPlanAction>[1]["action"], by: Actor) {
  return applyPlanAction(state, { action, at: AT, by });
}

function expectApprovedInvariant(state: PlanLifecycle): void {
  if (state.plan.status === "approved") {
    expect(state.plan.approvedRev).toBe(state.plan.currentRev);
  }
}

describe("plan arrows", () => {
  it("submits from draft by the router and approves by the owner", () => {
    const submitted = act(makeState(), { kind: "submit" }, ROUTER);
    expect(submitted.kind).toBe("done");
    if (submitted.kind !== "done") {
      throw new Error("expected done");
    }
    expect(submitted.next.plan.status).toBe("pending_approval");
    expectApprovedInvariant(submitted.next);
    const approved = act(submitted.next, { kind: "approve" }, OWNER);
    expect(approved.kind).toBe("done");
    if (approved.kind !== "done") {
      throw new Error("expected done");
    }
    expect(approved.next.plan.status).toBe("approved");
    expect(approved.next.plan.approvedRev).toBe(1);
    expect(approved.next.decisions.map((decision) => decision.kind)).toEqual(["approve"]);
    expectApprovedInvariant(approved.next);
    const handed = act(approved.next, { kind: "hand_over" }, OWNER);
    expect(handed.kind).toBe("done");
    if (handed.kind !== "done") {
      throw new Error("expected done");
    }
    expect(handed.next.plan.handedOverRev).toBe(1);
    expectApprovedInvariant(handed.next);
  });

  it("refuses submit with no revision, an open question, a rejected revision and unforced not_ready", () => {
    expect(
      act(
        makeState({ plan: makePlan({ currentHash: null, currentRev: 0, revision: null }) }),
        { kind: "submit" },
        ROUTER,
      ).kind,
    ).toBe("refused");
    const withQuestion = act(makeState(), { kind: "question", options: ["a"], text: "Which?" }, OWNER);
    if (withQuestion.kind !== "done") {
      throw new Error("expected question");
    }
    expect(act(withQuestion.next, { kind: "submit" }, ROUTER).kind).toBe("refused");
    const rejected = makeState({
      decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: 1, seq: 1 }],
    });
    expect(act(rejected, { kind: "submit" }, ROUTER).kind).toBe("refused");
    const notReady = makeState({
      validations: [{ at: AT, concerns: "no", rev: 1, session: "othersession0001", verdict: "not_ready" }],
    });
    expect(act(notReady, { kind: "submit" }, ROUTER).kind).toBe("refused");
    const forced = act(notReady, { kind: "force_submit" }, OWNER);
    if (forced.kind !== "done") {
      throw new Error("expected force");
    }
    expect(act(forced.next, { kind: "submit" }, ROUTER).kind).toBe("done");
    expect(act(makeState(), { kind: "submit" }, OWNER).kind).toBe("refused");
  });

  it("refuses owner arrows for non-owners and rejects back to draft recording the revision", () => {
    const pending = makeState({ plan: makePlan({ status: "pending_approval" }) });
    expect(act(pending, { kind: "approve" }, ROUTER).kind).toBe("refused");
    expect(act(pending, { kind: "reject" }, OTHER).kind).toBe("refused");
    expect(act(pending, { kind: "hand_over" }, ROUTER).kind).toBe("refused");
    expect(act(pending, { kind: "close" }, OTHER).kind).toBe("refused");
    const rejected = act(pending, { kind: "reject" }, OWNER);
    if (rejected.kind !== "done") {
      throw new Error("expected reject");
    }
    expect(rejected.next.plan.status).toBe("draft");
    expect(rejected.next.decisions[0]).toMatchObject({ kind: "reject", rev: 1 });
    expect(act(rejected.next, { kind: "submit" }, ROUTER).kind).toBe("refused");
  });

  it("saves while pending_approval and while approved return to draft keeping approved and handed revs", () => {
    for (const status of ["pending_approval", "approved"] as const) {
      const plan = makePlan({ approvedRev: 1, handedOverRev: 1, status });
      const outcome = applySave(plan, {
        at: AT,
        baseRev: 1,
        by: OWNER,
        draft: { body: "Next", steps: [step("alpha")] },
        incorporates: [],
        planId: plan.id,
      });
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") {
        throw new Error("expected created");
      }
      expect(outcome.next.status).toBe("draft");
      expect(outcome.next.approvedRev).toBe(1);
      expect(outcome.next.handedOverRev).toBe(1);
    }
  });

  it("skips only by the owner from draft with a reason", () => {
    const skipped = act(makeState(), { kind: "skip", reason: "not needed" }, OWNER);
    expect(skipped.kind).toBe("done");
    if (skipped.kind !== "done") {
      throw new Error("expected skip");
    }
    expect(skipped.next.plan.status).toBe("skipped");
    expect(skipped.next.plan.skipReason).toBe("not needed");
    expect(skipped.next.plan.endedAt).toBe(AT);
    expect(act(makeState(), { kind: "skip", reason: "" }, OWNER).kind).toBe("refused");
    expect(act(makeState(), { kind: "skip", reason: "x" }, ROUTER).kind).toBe("refused");
    for (const status of ["pending_approval", "approved"] as const) {
      expect(act(makeState({ plan: makePlan({ status }) }), { kind: "skip", reason: "x" }, OWNER).kind).toBe("refused");
    }
  });

  it("closes by the owner any time and by the router only when handed-over steps are done", () => {
    expect(act(makeState(), { kind: "close" }, OWNER).kind).toBe("done");
    expect(act(makeState(), { kind: "close" }, ROUTER).kind).toBe("refused");
    const doneState = makeState({
      handedSteps: [step("alpha")],
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        {
          key: "alpha",
          notes: null,
          prUrl: null,
          releases: 0,
          reviewSession: null,
          session: null,
          status: "done",
          verdicts: 0,
          version: 1,
        },
      ],
    });
    const closed = act(doneState, { kind: "close" }, ROUTER);
    expect(closed.kind).toBe("done");
    if (closed.kind !== "done") {
      throw new Error("expected close");
    }
    expect(closed.next.plan.endedAt).toBe(AT);
    const notDone = makeState({
      handedSteps: [step("alpha")],
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        {
          key: "alpha",
          notes: null,
          prUrl: null,
          releases: 0,
          reviewSession: null,
          session: null,
          status: "pending",
          verdicts: 0,
          version: 0,
        },
      ],
    });
    expect(act(notDone, { kind: "close" }, ROUTER).kind).toBe("refused");
  });

  it("makes decide_escalation due after three consecutive not_ready revisions", () => {
    const state = makeState({
      plan: makePlan({ currentRev: 3 }),
      validations: [1, 2, 3].map((rev) => ({
        at: AT,
        concerns: "no",
        rev,
        session: "othersession0001",
        verdict: "not_ready" as const,
      })),
    });
    expect(escalationDue(state)).toBe(true);
    expect(act(state, { decision: "submit", kind: "decide_escalation" }, ROUTER).kind).toBe("refused");
    const decided = act(state, { decision: "submit", kind: "decide_escalation" }, OWNER);
    expect(decided.kind).toBe("done");
    if (decided.kind !== "done") {
      throw new Error("expected decision");
    }
    expect(escalationDue(decided.next)).toBe(false);
    expect(decided.next.decisions[0]).toMatchObject({ kind: "decide_escalation", reason: "submit", rev: 3 });
    expect(act(decided.next, { kind: "submit" }, ROUTER).kind).toBe("done");
    expect(escalationDue(makeState())).toBe(false);
    expect(act(makeState(), { decision: "revise", kind: "decide_escalation" }, OWNER).kind).toBe("refused");
  });

  it("does not re-escalate until three new consecutive not_ready revisions follow an owner decision", () => {
    const validations = [1, 2, 3, 4].map((rev) => ({
      at: AT,
      concerns: "no",
      rev,
      session: "othersession0001",
      verdict: "not_ready" as const,
    }));
    const decided = makeState({
      decisions: [{ at: AT, by: "github:1", kind: "decide_escalation", reason: "revise", rev: 3, seq: 1 }],
      plan: makePlan({ currentRev: 4 }),
      validations,
    });
    expect(escalationDue(decided)).toBe(false);
    expect(act(decided, { decision: "revise", kind: "decide_escalation" }, OWNER).kind).toBe("refused");
    expect(act(decided, { kind: "submit" }, ROUTER).kind).toBe("refused");
    const freshStreak = makeState({
      decisions: [{ at: AT, by: "github:1", kind: "decide_escalation", reason: "revise", rev: 3, seq: 1 }],
      plan: makePlan({ currentRev: 6 }),
      validations: [4, 5, 6].map((rev) => ({
        at: AT,
        concerns: "no",
        rev,
        session: "othersession0001",
        verdict: "not_ready" as const,
      })),
    });
    expect(escalationDue(freshStreak)).toBe(true);
  });

  it("refuses router close when the handed-over revision is not the latest approval", () => {
    const olderHanded = makeState({
      handedSteps: [],
      plan: makePlan({ approvedRev: 2, currentRev: 2, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        {
          key: "alpha",
          notes: null,
          prUrl: null,
          releases: 0,
          reviewSession: null,
          session: null,
          status: "pending",
          verdicts: 0,
          version: 0,
        },
      ],
    });
    expect(act(olderHanded, { kind: "close" }, ROUTER).kind).toBe("refused");
    const olderDone = makeState({
      handedSteps: [step("alpha")],
      plan: makePlan({ approvedRev: 2, currentRev: 2, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        {
          key: "alpha",
          notes: null,
          prUrl: null,
          releases: 0,
          reviewSession: null,
          session: null,
          status: "done",
          verdicts: 0,
          version: 1,
        },
      ],
    });
    expect(act(olderDone, { kind: "close" }, ROUTER).kind).toBe("refused");
    expect(act(olderDone, { kind: "close" }, OWNER).kind).toBe("done");
  });

  it("closes by the router a handed-over revision with zero steps", () => {
    const state = makeState({
      handedSteps: [],
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [],
    });
    const closed = act(state, { kind: "close" }, ROUTER);
    expect(closed.kind).toBe("done");
    if (closed.kind !== "done") {
      throw new Error("expected close");
    }
    expect(closed.next.plan.status).toBe("closed");
  });

  it("refuses validation by the writing session and records another session once", () => {
    expect(act(makeState(), { concerns: "", kind: "validate", verdict: "ready" }, WRITER).kind).toBe("refused");
    expect(act(makeState(), { concerns: "", kind: "validate", verdict: "ready" }, OWNER).kind).toBe("refused");
    const validated = act(makeState(), { concerns: "", kind: "validate", verdict: "ready" }, OTHER);
    expect(validated.kind).toBe("done");
    if (validated.kind !== "done") {
      throw new Error("expected validation");
    }
    expect(validated.next.validations).toHaveLength(1);
    expect(act(validated.next, { concerns: "", kind: "validate", verdict: "ready" }, OTHER).kind).toBe("refused");
  });
});
