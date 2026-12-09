import type { Actor, PlanLifecycle, StepAction, StepRun } from "./contract.ts";
import type { SessionId } from "../../identities/index.ts";
import { dependenciesSettled } from "./next-actions.ts";

const ONE = 1;
const THREE = 3;
const ZERO = 0;

type StepMoveOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "stale"; readonly version: number };

function refused(reason: string): StepMoveOutcome {
  return { kind: "refused", reason };
}

interface StepContext {
  readonly by: Actor;
  readonly run: StepRun;
  readonly state: PlanLifecycle;
}

function matchingRun(run: StepRun, updated: StepRun): StepRun {
  if (run.key === updated.key) {
    return updated;
  }
  return run;
}

function replaceRun(ctx: StepContext, updated: StepRun): StepMoveOutcome {
  return {
    kind: "done",
    next: {
      ...ctx.state,
      stepRuns: ctx.state.stepRuns.map((run) => matchingRun(run, updated)),
    },
  };
}

function bump(run: StepRun, patch: Partial<StepRun>): StepRun {
  return { ...run, ...patch, version: run.version + ONE };
}

function takeForRework(ctx: StepContext, sessionId: SessionId): StepMoveOutcome {
  if (ctx.run.session !== null) {
    return refused("another session already holds the step");
  }
  return replaceRun(ctx, bump(ctx.run, { session: sessionId }));
}

function start(ctx: StepContext): StepMoveOutcome {
  if (ctx.by.kind !== "agent") {
    return refused("only an agent can start a step");
  }
  if (ctx.run.status === "changes_requested") {
    return takeForRework(ctx, ctx.by.sessionId);
  }
  if (ctx.run.status !== "pending") {
    return refused(`cannot start a ${ctx.run.status} step`);
  }
  if (!dependenciesSettled(ctx.state, ctx.run.key)) {
    return refused("step dependencies are not done or awaiting_merge");
  }
  return replaceRun(ctx, bump(ctx.run, { session: ctx.by.sessionId, status: "in_progress" }));
}

function isHolder(ctx: StepContext): boolean {
  return ctx.by.kind === "agent" && ctx.run.session !== null && ctx.by.sessionId === ctx.run.session;
}

function submitForReview(ctx: StepContext, prUrl: string): StepMoveOutcome {
  if (!isHolder(ctx)) {
    return refused("only the session holding the step can submit it for review");
  }
  if (ctx.run.status !== "in_progress") {
    return refused(`cannot submit a ${ctx.run.status} step for review`);
  }
  if (prUrl.trim() === "") {
    return refused("submit_for_review needs a pr_url");
  }
  return replaceRun(ctx, bump(ctx.run, { prUrl, status: "ready_for_review" }));
}

function reviewStart(ctx: StepContext): StepMoveOutcome {
  if (ctx.by.kind !== "agent") {
    return refused("only an agent can start a review");
  }
  if (ctx.run.status !== "ready_for_review") {
    return refused(`cannot review a ${ctx.run.status} step`);
  }
  if (ctx.run.session !== null && ctx.by.sessionId === ctx.run.session) {
    return refused("the implementing session cannot review its own step");
  }
  return replaceRun(ctx, bump(ctx.run, { reviewSession: ctx.by.sessionId, status: "in_review" }));
}

function isReviewer(ctx: StepContext): boolean {
  return ctx.by.kind === "agent" && ctx.run.reviewSession !== null && ctx.by.sessionId === ctx.run.reviewSession;
}

function reviewVerdict(
  ctx: StepContext,
  action: "request_changes" | "approve_review" | "comment_review",
): StepMoveOutcome {
  if (!isReviewer(ctx)) {
    return refused("only the session reviewing the step can give a verdict");
  }
  if (ctx.run.status !== "in_review") {
    return refused(`cannot give a verdict on a ${ctx.run.status} step`);
  }
  const verdicts = ctx.run.verdicts + ONE;
  if (action === "request_changes" && verdicts < THREE) {
    return replaceRun(ctx, bump(ctx.run, { status: "changes_requested", verdicts }));
  }
  return replaceRun(ctx, bump(ctx.run, { status: "awaiting_merge", verdicts }));
}

function feedback(ctx: StepContext): StepMoveOutcome {
  if (ctx.by.kind !== "router") {
    return refused("only the router can record feedback");
  }
  if (ctx.run.status !== "awaiting_merge") {
    return refused(`cannot record feedback on a ${ctx.run.status} step`);
  }
  return replaceRun(ctx, bump(ctx.run, { status: "changes_requested", verdicts: ZERO }));
}

function rework(ctx: StepContext): StepMoveOutcome {
  if (!isHolder(ctx)) {
    return refused("only the session holding the step can rework it");
  }
  if (ctx.run.status !== "changes_requested") {
    return refused(`cannot rework a ${ctx.run.status} step`);
  }
  return replaceRun(ctx, bump(ctx.run, { status: "in_progress" }));
}

function merged(ctx: StepContext): StepMoveOutcome {
  if (ctx.by.kind !== "router") {
    return refused("only the router can record a merge");
  }
  if (ctx.run.status !== "awaiting_merge") {
    return refused(`cannot merge a ${ctx.run.status} step`);
  }
  return replaceRun(ctx, bump(ctx.run, { status: "done" }));
}

function fail(ctx: StepContext): StepMoveOutcome {
  if (!isHolder(ctx)) {
    return refused("only the session holding the step can fail it");
  }
  if (ctx.run.status !== "in_progress") {
    return refused(`cannot fail a ${ctx.run.status} step`);
  }
  return replaceRun(ctx, bump(ctx.run, { status: "failed" }));
}

function release(ctx: StepContext): StepMoveOutcome {
  if (ctx.run.status !== "in_progress") {
    return refused(`cannot release a ${ctx.run.status} step`);
  }
  if (ctx.by.kind === "owner") {
    return replaceRun(ctx, bump(ctx.run, { status: "pending" }));
  }
  if (!isHolder(ctx)) {
    return refused("only the session holding the step or the owner can release it");
  }
  const releases = ctx.run.releases + ONE;
  if (releases >= THREE) {
    return replaceRun(ctx, bump(ctx.run, { releases, status: "failed" }));
  }
  return replaceRun(ctx, bump(ctx.run, { releases, status: "pending" }));
}

function retry(ctx: StepContext): StepMoveOutcome {
  if (ctx.by.kind !== "owner") {
    return refused("only the owner can retry a step");
  }
  if (ctx.run.status !== "failed") {
    return refused(`cannot retry a ${ctx.run.status} step`);
  }
  return replaceRun(ctx, bump(ctx.run, { releases: ZERO, status: "in_progress" }));
}

function isEnded(state: PlanLifecycle): boolean {
  return state.plan.status === "closed" || state.plan.status === "skipped";
}

const STEP_MOVES = {
  approve_review: reviewVerdict,
  comment_review: reviewVerdict,
  fail,
  feedback,
  merged,
  release,
  request_changes: reviewVerdict,
  retry,
  review_start: reviewStart,
  rework,
  start,
};

function isReviewVerdict(kind: StepAction["kind"]): kind is "request_changes" | "approve_review" | "comment_review" {
  return kind === "request_changes" || kind === "approve_review" || kind === "comment_review";
}

function dispatchStep(ctx: StepContext, action: StepAction): StepMoveOutcome {
  if (action.kind === "submit_for_review") {
    return submitForReview(ctx, action.prUrl);
  }
  if (isReviewVerdict(action.kind)) {
    return STEP_MOVES[action.kind](ctx, action.kind);
  }
  return STEP_MOVES[action.kind](ctx);
}

function applyStepAction(
  state: PlanLifecycle,
  input: {
    readonly action: StepAction;
    readonly by: Actor;
    readonly expectedVersion: number;
    readonly key: string;
  },
): StepMoveOutcome {
  if (isEnded(state)) {
    return refused(`plan is ${state.plan.status}`);
  }
  if (!state.handedSteps.some((step) => step.key === input.key)) {
    return refused("step is not in the handed-over revision");
  }
  const run = state.stepRuns.find((item) => item.key === input.key);
  if (!run) {
    return refused("step has no run");
  }
  if (input.expectedVersion !== run.version) {
    return { kind: "stale", version: run.version };
  }
  return dispatchStep({ by: input.by, run, state }, input.action);
}

export { applyStepAction };
