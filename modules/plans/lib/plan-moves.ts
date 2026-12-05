import type { Actor, Plan, PlanAction, PlanDecision, PlanDecisionKind, PlanLifecycle } from "./contract.ts";
import { actorLabel, addQuestion, answerQuestion, hasOpenQuestion } from "./questions.ts";

const ONE = 1;
const THREE = 3;
const ZERO = 0;

export type PlanMoveOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string };

function refused(reason: string): PlanMoveOutcome {
  return { kind: "refused", reason };
}

function done(next: PlanLifecycle): PlanMoveOutcome {
  return { kind: "done", next };
}

function withPlan(state: PlanLifecycle, plan: Plan): PlanLifecycle {
  return { ...state, plan };
}

function recordDecision(
  state: PlanLifecycle,
  kind: PlanDecisionKind,
  by: Actor,
  at: string,
  rev: number | null,
  reason: string | null = null,
): PlanLifecycle {
  const decision: PlanDecision = {
    at,
    by: actorLabel(by),
    kind,
    reason,
    rev,
    seq: state.decisions.length + ONE,
  };
  return { ...state, decisions: [...state.decisions, decision] };
}

function isOwner(by: Actor): boolean {
  return by.kind === "owner";
}

function rejectedCurrent(state: PlanLifecycle): boolean {
  return state.decisions.some(
    (decision) =>
      decision.rev === state.plan.currentRev &&
      (decision.kind === "reject" || (decision.kind === "decide_escalation" && decision.reason === "revise")),
  );
}

function forcedCurrent(state: PlanLifecycle): boolean {
  return state.decisions.some(
    (decision) =>
      decision.rev === state.plan.currentRev &&
      (decision.kind === "force_submit" || (decision.kind === "decide_escalation" && decision.reason === "submit")),
  );
}

function hasNotReady(state: PlanLifecycle): boolean {
  return state.validations.some(
    (validation) => validation.rev === state.plan.currentRev && validation.verdict === "not_ready",
  );
}

export function escalationDue(state: PlanLifecycle): boolean {
  const current = state.plan.currentRev;
  if (current < THREE) {
    return false;
  }
  let lastDecisionRev = ZERO;
  for (const decision of state.decisions) {
    if (decision.rev !== null && decision.rev > lastDecisionRev) {
      lastDecisionRev = decision.rev;
    }
  }
  if (current - lastDecisionRev < THREE) {
    return false;
  }
  const streak = [current, current - ONE, current - ONE - ONE];
  return streak.every((rev) =>
    state.validations.some((validation) => validation.rev === rev && validation.verdict === "not_ready"),
  );
}

function submit(state: PlanLifecycle, by: Actor): PlanMoveOutcome {
  if (by.kind !== "router") {
    return refused("only the router can submit");
  }
  if (state.plan.status !== "draft") {
    return refused(`cannot submit a ${state.plan.status} plan`);
  }
  if (state.plan.currentRev <= ZERO) {
    return refused("plan has no revision to submit");
  }
  if (hasOpenQuestion(state)) {
    return refused("an open question blocks submit");
  }
  if (rejectedCurrent(state)) {
    return refused("current revision was rejected");
  }
  if (hasNotReady(state) && !forcedCurrent(state)) {
    return refused("current revision is not_ready without force_submit");
  }
  return done(withPlan(state, { ...state.plan, status: "pending_approval" }));
}

function approve(state: PlanLifecycle, by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can approve");
  }
  if (state.plan.status !== "pending_approval") {
    return refused(`cannot approve a ${state.plan.status} plan`);
  }
  const next = withPlan(state, {
    ...state.plan,
    approvedRev: state.plan.currentRev,
    status: "approved",
  });
  return done(recordDecision(next, "approve", by, at, state.plan.currentRev));
}

function reject(state: PlanLifecycle, by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can reject");
  }
  if (state.plan.status !== "pending_approval") {
    return refused(`cannot reject a ${state.plan.status} plan`);
  }
  const next = withPlan(state, { ...state.plan, status: "draft" });
  return done(recordDecision(next, "reject", by, at, state.plan.currentRev));
}

function handOver(state: PlanLifecycle, by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can hand over");
  }
  if (state.plan.status !== "approved" || state.plan.approvedRev === null) {
    return refused(`cannot hand over a ${state.plan.status} plan`);
  }
  const next = withPlan(state, { ...state.plan, handedOverRev: state.plan.approvedRev });
  return done(recordDecision(next, "hand_over", by, at, state.plan.approvedRev));
}

function skip(state: PlanLifecycle, reason: string, by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can skip");
  }
  if (state.plan.status !== "draft") {
    return refused(`cannot skip a ${state.plan.status} plan`);
  }
  if (reason.trim() === "") {
    return refused("skip needs a reason");
  }
  const next = withPlan(state, { ...state.plan, endedAt: at, skipReason: reason, status: "skipped" });
  return done(
    recordDecision(next, "skip", by, at, state.plan.currentRev > ZERO ? state.plan.currentRev : null, reason),
  );
}

function routerCanClose(state: PlanLifecycle): boolean {
  if (
    state.plan.status !== "approved" ||
    state.plan.handedOverRev === null ||
    state.plan.handedOverRev !== state.plan.approvedRev
  ) {
    return false;
  }
  return state.handedSteps.every((step) => {
    const run = state.stepRuns.find((item) => item.key === step.key);
    return run !== undefined && run.status === "done";
  });
}

function close(state: PlanLifecycle, by: Actor, at: string): PlanMoveOutcome {
  const status = state.plan.status;
  if (status !== "draft" && status !== "pending_approval" && status !== "approved") {
    return refused(`cannot close a ${status} plan`);
  }
  if (by.kind === "router") {
    if (!routerCanClose(state)) {
      return refused("router can close only an approved plan with every handed-over step done");
    }
  } else if (!isOwner(by)) {
    return refused("only the owner can close");
  }
  const next = withPlan(state, { ...state.plan, endedAt: at, status: "closed" });
  return done(recordDecision(next, "close", by, at, state.plan.currentRev > ZERO ? state.plan.currentRev : null));
}

function forceSubmit(state: PlanLifecycle, by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can force a submit");
  }
  if (state.plan.status !== "draft" || state.plan.currentRev <= ZERO) {
    return refused(`cannot force submit a ${state.plan.status} plan`);
  }
  return done(recordDecision(state, "force_submit", by, at, state.plan.currentRev));
}

function decideEscalation(state: PlanLifecycle, decision: "revise" | "submit", by: Actor, at: string): PlanMoveOutcome {
  if (!isOwner(by)) {
    return refused("only the owner can decide an escalation");
  }
  if (!escalationDue(state)) {
    return refused("no escalation is due");
  }
  return done(recordDecision(state, "decide_escalation", by, at, state.plan.currentRev, decision));
}

function validate(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "validate" }>,
  by: Actor,
  at: string,
): PlanMoveOutcome {
  if (by.kind !== "agent" && by.kind !== "judge") {
    return refused("only a session can validate");
  }
  if (state.plan.currentRev <= ZERO) {
    return refused("plan has no revision to validate");
  }
  if (state.currentWrittenBySession !== null && by.sessionId === state.currentWrittenBySession) {
    return refused("the writing session cannot validate its own revision");
  }
  const duplicate = state.validations.some(
    (item) => item.rev === state.plan.currentRev && item.session === by.sessionId,
  );
  if (duplicate) {
    return refused("this session already validated the current revision");
  }
  return done({
    ...state,
    validations: [
      ...state.validations,
      { at, concerns: action.concerns, rev: state.plan.currentRev, session: by.sessionId, verdict: action.verdict },
    ],
  });
}

export function applyPlanAction(
  state: PlanLifecycle,
  input: { readonly action: PlanAction; readonly at: string; readonly by: Actor },
): PlanMoveOutcome {
  const { action, at, by } = input;
  if (state.plan.status === "closed" || state.plan.status === "skipped") {
    return refused(`plan is ${state.plan.status}`);
  }
  switch (action.kind) {
    case "submit":
      return submit(state, by);
    case "approve":
      return approve(state, by, at);
    case "reject":
      return reject(state, by, at);
    case "hand_over":
      return handOver(state, by, at);
    case "skip":
      return skip(state, action.reason, by, at);
    case "close":
      return close(state, by, at);
    case "force_submit":
      return forceSubmit(state, by, at);
    case "decide_escalation":
      return decideEscalation(state, action.decision, by, at);
    case "question":
      return addQuestion(state, action, by, at);
    case "answer":
      return answerQuestion(state, action, by, at);
    case "validate":
      return validate(state, action, by, at);
  }
}
