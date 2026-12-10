import type {
  ActOutcome,
  Actor,
  FinishRunInput,
  PlanFinding,
  PlanView,
  StepAction,
  StepRun,
  WorkRequest,
} from "../../../plans/index.ts";
import type { TkContext, TkReply } from "./tk-context.ts";
import { asAgent, conflict, readReply, writeReply } from "./tk-context.ts";
import { stepOf, stepRunOf, viewOf } from "./tk-view.ts";
import { roleGuide } from "../../../judge/index.ts";
import { textField } from "./tk-body.ts";

interface HoldClaim {
  readonly action: StepAction;
  readonly key: string;
  readonly step: StepRun;
}

const IMPLEMENTER_HOLDABLE: ReadonlySet<StepRun["status"]> = new Set(["changes_requested", "pending"]);

function holdAction(ctx: TkContext, step: StepRun): StepAction | null {
  if (ctx.run.role === "implementer" && IMPLEMENTER_HOLDABLE.has(step.status)) {
    return { kind: "start" };
  }
  if (ctx.run.role === "reviewer" && step.status === "ready_for_review") {
    return { kind: "review_start" };
  }
  return null;
}

function claimOf(ctx: TkContext, view: PlanView): HoldClaim | null {
  const { stepKey } = ctx.run;
  if (stepKey === null) {
    return null;
  }
  const step = stepRunOf(view, stepKey);
  if (step === null) {
    return null;
  }
  const action = holdAction(ctx, step);
  if (action === null) {
    return null;
  }
  return { action, key: stepKey, step };
}

function holdRefusal(outcome: ActOutcome): TkReply | null {
  if (outcome.kind === "done") {
    return null;
  }
  if (outcome.kind === "refused") {
    return conflict(outcome.reason);
  }
  return conflict("step changed while claiming it");
}

function claimHold(ctx: TkContext, by: Actor, view: PlanView): TkReply | null {
  const claim = claimOf(ctx, view);
  if (claim === null) {
    return null;
  }
  return holdRefusal(
    ctx.store.stepAct({
      action: claim.action,
      at: ctx.at,
      by,
      expectedVersion: claim.step.version,
      key: claim.key,
      planId: ctx.planId,
    }),
  );
}

function markRunning(ctx: TkContext): void {
  if (ctx.run.status === "starting") {
    ctx.store.startRun(ctx.run.id, { at: ctx.at, handle: null, sessionFile: null });
  }
}

function workOf(ctx: TkContext): WorkRequest | null {
  return ctx.store.listWork(ctx.planId).find((item) => item.id === ctx.run.workId) ?? null;
}

function notesOf(step: StepRun | null): string | null {
  if (step === null) {
    return null;
  }
  return step.notes;
}

function questionsOf(ctx: TkContext, view: PlanView): Readonly<Record<string, unknown>> {
  if (ctx.run.role === "planner") {
    return { questions: view.questions };
  }
  return {};
}

function sortedFindings(view: PlanView): readonly PlanFinding[] {
  return view.validation
    .flatMap((validation) => validation.findings)
    .toSorted((left, right) => {
      if (left.rev !== right.rev) {
        return left.rev - right.rev;
      }
      return left.number - right.number;
    });
}

function findingsOf(ctx: TkContext, view: PlanView): Readonly<Record<string, unknown>> {
  if (ctx.run.role === "verifier") {
    return { findings: sortedFindings(view) };
  }
  return {};
}

function startReply(ctx: TkContext, view: PlanView, work: WorkRequest): TkReply {
  const step = stepOf(view, ctx.run.stepKey);
  return writeReply({
    brief: work.brief,
    ...findingsOf(ctx, view),
    notes: notesOf(stepRunOf(view, ctx.run.stepKey)),
    plan: view.plan,
    ...questionsOf(ctx, view),
    resumeFrom: work.resumeFrom,
    step,
    work,
  });
}

function readGuide(ctx: TkContext): TkReply {
  return readReply({ guide: roleGuide(ctx.run.role), role: ctx.run.role });
}

function startWork(ctx: TkContext): TkReply {
  const view = viewOf(ctx);
  const work = workOf(ctx);
  if (view === null || work === null) {
    return conflict("plan is not open");
  }
  return asAgent(ctx, (by) => {
    const refusal = claimHold(ctx, by, view);
    if (refusal !== null) {
      return refusal;
    }
    markRunning(ctx);
    return startReply(ctx, viewOf(ctx) ?? view, work);
  });
}

function finishBase(ctx: TkContext): FinishRunInput {
  const concern = textField(ctx.body, "concern");
  if (concern === null || concern.trim() === "") {
    return { at: ctx.at, concern: null, outcome: "clean", runId: ctx.run.id };
  }
  return { at: ctx.at, concern, outcome: "concern", runId: ctx.run.id };
}

function finishInput(ctx: TkContext): FinishRunInput {
  const base = finishBase(ctx);
  const sessionFile = textField(ctx.body, "sessionFile");
  if (sessionFile === null) {
    return base;
  }
  return { ...base, sessionFile };
}

function finishWork(ctx: TkContext): TkReply {
  const input = finishInput(ctx);
  if (!ctx.store.finishRun(input)) {
    return conflict("run already ended");
  }
  return writeReply({ concern: input.concern, outcome: input.outcome, runId: ctx.run.id });
}

export { finishWork, readGuide, startWork };
