import type { Actor, Plan, PlanAction, PlanDecision, PlanLifecycle } from "./contract.ts";
import { actorLabel, addQuestion, answerQuestion, hasOpenQuestion, isOwnerActing } from "./questions.ts";

const ONE = 1;
const THREE = 3;
const ZERO = 0;

type PlanMoveOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "stale"; readonly version: number };

function refused(reason: string): PlanMoveOutcome {
  return { kind: "refused", reason };
}
function done(next: PlanLifecycle): PlanMoveOutcome {
  return { kind: "done", next };
}
function withPlan(state: PlanLifecycle, plan: Plan): PlanLifecycle {
  return { ...state, plan };
}

interface MoveActor {
  readonly at: string;
  readonly by: Actor;
}

interface Decision extends Pick<PlanDecision, "kind" | "rev"> {
  readonly reason?: string | null;
}
function recordDecision(state: PlanLifecycle, actor: MoveActor, entry: Decision): PlanLifecycle {
  const decision: PlanDecision = {
    at: actor.at,
    by: actorLabel(actor.by),
    kind: entry.kind,
    reason: entry.reason ?? null,
    rev: entry.rev,
    seq: state.decisions.length + ONE,
  };
  return { ...state, decisions: [...state.decisions, decision] };
}
function hasDecision(state: PlanLifecycle, kind: "reject" | "force_submit", reason: "revise" | "submit"): boolean {
  return state.decisions.some(
    (decision) =>
      decision.rev === state.plan.currentRev &&
      (decision.kind === kind || (decision.kind === "decide_escalation" && decision.reason === reason)),
  );
}
function hasNotReady(state: PlanLifecycle, rev: number): boolean {
  return state.validations.some((validation) => validation.rev === rev && validation.verdict === "not_ready");
}
function latestDecisionRev(state: PlanLifecycle): number {
  let latest = ZERO;
  for (const decision of state.decisions) {
    if (decision.rev !== null && decision.rev > latest) {
      latest = decision.rev;
    }
  }
  return latest;
}
function escalationDue(state: PlanLifecycle): boolean {
  const current = state.plan.currentRev;
  if (current < THREE) {
    return false;
  }
  if (current - latestDecisionRev(state) < THREE) {
    return false;
  }
  const streak = [current, current - ONE, current - ONE - ONE];
  return streak.every((rev) => hasNotReady(state, rev));
}
function submitRevision(state: PlanLifecycle): PlanMoveOutcome {
  if (hasOpenQuestion(state)) {
    return refused("an open question blocks submit");
  }
  if (hasDecision(state, "reject", "revise")) {
    return refused("current revision was rejected");
  }
  if (hasNotReady(state, state.plan.currentRev) && !hasDecision(state, "force_submit", "submit")) {
    return refused("current revision is not_ready without force_submit");
  }
  return done(withPlan(state, { ...state.plan, status: "pending_approval" }));
}
function submit(state: PlanLifecycle, { by }: MoveActor): PlanMoveOutcome {
  if (by.kind !== "router") {
    return refused("only the router can submit");
  }
  if (state.plan.status !== "draft") {
    return refused(`cannot submit a ${state.plan.status} plan`);
  }
  if (state.plan.currentRev <= ZERO) {
    return refused("plan has no revision to submit");
  }
  return submitRevision(state);
}
function reviewedPlan(plan: Plan, kind: "approve" | "reject"): Plan {
  if (kind === "approve") {
    return { ...plan, approvedRev: plan.currentRev, status: "approved" };
  }
  return { ...plan, status: "draft" };
}
function approvalDecision(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "approve" | "reject" }>,
  actor: MoveActor,
): PlanMoveOutcome {
  const { kind, rev } = action;
  if (actor.by.kind !== "owner") {
    return refused(`only the owner can ${kind}`);
  }
  if (rev !== state.plan.currentRev) {
    return { kind: "stale", version: state.plan.currentRev };
  }
  if (state.plan.status !== "pending_approval") {
    return refused(`cannot ${kind} a ${state.plan.status} plan`);
  }
  const next = withPlan(state, reviewedPlan(state.plan, kind));
  return done(recordDecision(next, actor, { kind, rev: state.plan.currentRev }));
}
function handOver(state: PlanLifecycle, rev: number, actor: MoveActor): PlanMoveOutcome {
  if (actor.by.kind !== "owner") {
    return refused("only the owner can hand over");
  }
  if (state.plan.status !== "approved" || state.plan.approvedRev === null) {
    return refused(`cannot hand over a ${state.plan.status} plan`);
  }
  if (rev !== state.plan.approvedRev) {
    return { kind: "stale", version: state.plan.approvedRev };
  }
  const next = withPlan(state, { ...state.plan, handedOverRev: state.plan.approvedRev });
  return done(recordDecision(next, actor, { kind: "hand_over", rev: state.plan.approvedRev }));
}
function existingRev(plan: Plan): number | null {
  if (plan.currentRev > ZERO) {
    return plan.currentRev;
  }
  return null;
}
function skip(state: PlanLifecycle, reason: string, actor: MoveActor): PlanMoveOutcome {
  if (actor.by.kind !== "owner") {
    return refused("only the owner can skip");
  }
  if (state.plan.status !== "draft") {
    return refused(`cannot skip a ${state.plan.status} plan`);
  }
  if (reason.trim() === "") {
    return refused("skip needs a reason");
  }
  const next = withPlan(state, { ...state.plan, endedAt: actor.at, skipReason: reason, status: "skipped" });
  return done(recordDecision(next, actor, { kind: "skip", reason, rev: existingRev(state.plan) }));
}
function routerCanClose(state: PlanLifecycle): boolean {
  const { status, handedOverRev, approvedRev } = state.plan;
  if (status !== "approved" || handedOverRev === null || handedOverRev !== approvedRev) {
    return false;
  }
  return state.handedSteps.every((step) => {
    const run = state.stepRuns.find((item) => item.key === step.key);
    if (!run) {
      return false;
    }
    return run.status === "done";
  });
}
function canEnd(status: Plan["status"]): boolean {
  return status === "draft" || status === "pending_approval" || status === "approved";
}
function closeDenial(state: PlanLifecycle, by: Actor): string | null {
  if (by.kind === "router") {
    if (!routerCanClose(state)) {
      return "router can close only an approved plan with every handed-over step done";
    }
    return null;
  }
  if (!isOwnerActing(by)) {
    return "only the owner can close";
  }
  return null;
}
function close(state: PlanLifecycle, actor: MoveActor): PlanMoveOutcome {
  const { status } = state.plan;
  if (!canEnd(status)) {
    return refused(`cannot close a ${status} plan`);
  }
  const denial = closeDenial(state, actor.by);
  if (denial !== null) {
    return refused(denial);
  }
  const next = withPlan(state, { ...state.plan, endedAt: actor.at, status: "closed" });
  return done(recordDecision(next, actor, { kind: "close", rev: existingRev(state.plan) }));
}
function forceSubmit(state: PlanLifecycle, actor: MoveActor): PlanMoveOutcome {
  if (actor.by.kind !== "owner") {
    return refused("only the owner can force a submit");
  }
  if (state.plan.status !== "draft" || state.plan.currentRev <= ZERO) {
    return refused(`cannot force submit a ${state.plan.status} plan`);
  }
  return done(recordDecision(state, actor, { kind: "force_submit", rev: state.plan.currentRev }));
}
function decideEscalation(state: PlanLifecycle, decision: "revise" | "submit", actor: MoveActor): PlanMoveOutcome {
  if (actor.by.kind !== "owner") {
    return refused("only the owner can decide an escalation");
  }
  if (!escalationDue(state)) {
    return refused("no escalation is due");
  }
  return done(
    recordDecision(state, actor, { kind: "decide_escalation", reason: decision, rev: state.plan.currentRev }),
  );
}
function recordValidation(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "validate" }>,
  { at, session }: { readonly at: string; readonly session: string },
): PlanMoveOutcome {
  if (state.currentWrittenBySession !== null && session === state.currentWrittenBySession) {
    return refused("the writing session cannot validate its own revision");
  }
  const duplicate = state.validations.some((item) => item.rev === state.plan.currentRev && item.session === session);
  if (duplicate) {
    return refused("this session already validated the current revision");
  }
  return done({
    ...state,
    validations: [
      ...state.validations,
      { at, concerns: action.concerns, rev: state.plan.currentRev, session, verdict: action.verdict },
    ],
  });
}
function validate(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "validate" }>,
  { at, by }: MoveActor,
): PlanMoveOutcome {
  if (by.kind !== "agent" && by.kind !== "judge") {
    return refused("only a session can validate");
  }
  if (state.plan.currentRev <= ZERO) {
    return refused("plan has no revision to validate");
  }
  if (action.rev !== state.plan.currentRev) {
    return { kind: "stale", version: state.plan.currentRev };
  }
  return recordValidation(state, action, { at, session: by.sessionId });
}

const SIMPLE_MOVES = { close, force_submit: forceSubmit, submit };

type MoveInput = MoveActor & { readonly action: PlanAction };

function dispatchNonRevision(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "question" | "answer" | keyof typeof SIMPLE_MOVES }>,
  actor: MoveActor,
): PlanMoveOutcome {
  if (action.kind === "question") {
    return addQuestion(state, action, actor);
  }
  if (action.kind === "answer") {
    return answerQuestion(state, action, actor);
  }
  return SIMPLE_MOVES[action.kind](state, actor);
}
type RevisionAction = Extract<PlanAction, { kind: "approve" | "hand_over" | "reject" }>;
function isRevisionAction(action: PlanAction): action is RevisionAction {
  return action.kind === "approve" || action.kind === "hand_over" || action.kind === "reject";
}
function dispatchRevision(state: PlanLifecycle, action: RevisionAction, actor: MoveActor): PlanMoveOutcome {
  if (action.kind === "hand_over") {
    return handOver(state, action.rev, actor);
  }
  return approvalDecision(state, action, actor);
}
function dispatchPlan(state: PlanLifecycle, input: MoveInput): PlanMoveOutcome {
  const { action } = input;
  if (action.kind === "validate") {
    return validate(state, action, input);
  }
  if (isRevisionAction(action)) {
    return dispatchRevision(state, action, input);
  }
  if (action.kind === "skip") {
    return skip(state, action.reason, input);
  }
  if (action.kind === "decide_escalation") {
    return decideEscalation(state, action.decision, input);
  }
  return dispatchNonRevision(state, action, input);
}
function applyPlanAction(state: PlanLifecycle, input: MoveInput): PlanMoveOutcome {
  if (state.plan.status === "closed" || state.plan.status === "skipped") {
    return refused(`plan is ${state.plan.status}`);
  }
  return dispatchPlan(state, input);
}

export { applyPlanAction, escalationDue };
