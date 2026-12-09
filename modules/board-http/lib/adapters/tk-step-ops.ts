import type { Actor, StepAction, WorkRole } from "../../../plans/index.ts";
import type { Body, TkContext, TkReply } from "./tk-context.ts";
import { actReply, asAgent, badRequest, conflict, forbidden } from "./tk-context.ts";
import { intField, nonEmptyText, textField } from "./tk-body.ts";
import { currentStepRun } from "./tk-view.ts";

const ACTIONS_BY_ROLE: Readonly<Record<WorkRole, readonly string[]>> = {
  implementer: ["start", "submit_for_review", "rework", "fail", "release"],
  planner: [],
  reviewer: ["review_start"],
  verifier: [],
};

const PLAIN_ACTIONS: Readonly<Record<string, StepAction>> = {
  fail: { kind: "fail" },
  release: { kind: "release" },
  review_start: { kind: "review_start" },
  rework: { kind: "rework" },
  start: { kind: "start" },
};

const REVIEW_VERDICTS: Readonly<Record<string, StepAction>> = {
  approve: { kind: "approve_review" },
  comment: { kind: "comment_review" },
  request_changes: { kind: "request_changes" },
};

function submitAction(body: Body): StepAction | null {
  const prUrl = nonEmptyText(body, "prUrl");
  if (prUrl === null) {
    return null;
  }
  return { kind: "submit_for_review", prUrl };
}

function stepActionOf(name: string, body: Body): StepAction | null {
  if (name === "submit_for_review") {
    return submitAction(body);
  }
  return PLAIN_ACTIONS[name] ?? null;
}

function runStepAction(ctx: TkContext, by: Actor, action: StepAction): TkReply {
  const { stepKey } = ctx.run;
  if (stepKey === null) {
    return forbidden("run has no step scope");
  }
  const step = currentStepRun(ctx, stepKey);
  if (step === null) {
    return conflict("step is not in the handed-over revision");
  }
  const expectedVersion = intField(ctx.body, "expectedVersion") ?? step.version;
  return actReply(ctx.store.stepAct({ action, at: ctx.at, by, expectedVersion, key: stepKey, planId: ctx.planId }));
}

function updateStep(ctx: TkContext): TkReply {
  const name = nonEmptyText(ctx.body, "action");
  if (name === null) {
    return badRequest("action is required");
  }
  if (!ACTIONS_BY_ROLE[ctx.run.role].includes(name)) {
    return forbidden(`this run cannot take the action ${name}`);
  }
  const action = stepActionOf(name, ctx.body);
  if (action === null) {
    return badRequest("submit_for_review needs a prUrl");
  }
  return asAgent(ctx, (by) => runStepAction(ctx, by, action));
}

function planVerdict(verdict: string): "not_ready" | "ready" | null {
  if (verdict === "ready" || verdict === "not_ready") {
    return verdict;
  }
  return null;
}

function validatePlan(ctx: TkContext, verdict: string): TkReply {
  const plan = ctx.store.load(ctx.planId);
  const checked = planVerdict(verdict);
  if (plan === null || checked === null) {
    return badRequest("verdict must be ready or not_ready on an existing plan");
  }
  const rev = intField(ctx.body, "rev");
  if (rev === null) {
    return badRequest("rev is required: the plan revision the verdict is about");
  }
  const concerns = textField(ctx.body, "concerns") ?? "";
  return asAgent(ctx, (by) =>
    actReply(
      ctx.store.act({
        action: { concerns, kind: "validate", rev, verdict: checked },
        at: ctx.at,
        by,
        planId: ctx.planId,
      }),
    ),
  );
}

function reviewVerdict(ctx: TkContext, verdict: string): TkReply {
  const action = REVIEW_VERDICTS[verdict] ?? null;
  if (action === null) {
    return badRequest("verdict must be approve, request_changes or comment");
  }
  return asAgent(ctx, (by) => runStepAction(ctx, by, action));
}

function validateStep(ctx: TkContext): TkReply {
  const verdict = nonEmptyText(ctx.body, "verdict");
  if (verdict === null) {
    return badRequest("verdict is required");
  }
  if (ctx.run.role === "verifier") {
    return validatePlan(ctx, verdict);
  }
  return reviewVerdict(ctx, verdict);
}

export { updateStep, validateStep };
