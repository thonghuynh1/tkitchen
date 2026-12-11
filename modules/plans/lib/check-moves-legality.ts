import type { Actor, PlanState, StepRun, StepStatus } from "./contract.ts";
import {
  currentValidations,
  dependenciesSettled,
  hasUnincorporatedAnswer,
  planningActionKind,
  rejectedCurrent,
} from "./next-actions.ts";
import { no, ok, trialPlan, trialStep } from "./check-moves-trials.ts";
import type { LegalOutcome } from "./check-moves-trials.ts";
import { isOpenQuestion } from "./questions.ts";

type TrialStepKind =
  | "approve_review"
  | "comment_review"
  | "fail"
  | "feedback"
  | "merged"
  | "release"
  | "request_changes"
  | "retry"
  | "review_start"
  | "start";

type CommandFields = Readonly<Record<"answer" | "answer_question", { readonly question: number }>> &
  Readonly<Record<"approve" | "reject" | "hand_over", { readonly rev: number }>> &
  Readonly<Record<"close" | "force_submit" | "plan" | "replan" | "revise" | "submit" | "unpause", object>> &
  Readonly<Record<"implement" | "instruct" | "merge" | "review" | "step_failed", { readonly stepKey: string }>> &
  Readonly<Record<TrialStepKind, { readonly expectedVersion: number; readonly stepKey: string }>> & {
    readonly decide_escalation: { readonly decision?: "revise" | "submit" };
    readonly question: { readonly options: readonly string[]; readonly text: string };
    readonly rework: { readonly expectedVersion?: number; readonly stepKey: string };
    readonly skip: { readonly reason: string };
    readonly submit_for_review: { readonly expectedVersion: number; readonly prUrl: string; readonly stepKey: string };
    readonly verify: { readonly rev?: number };
  };

type CommandKind = keyof CommandFields;
type Command<Kind extends CommandKind> = {
  [Key in Kind]: { readonly kind: Key } & CommandFields[Key];
}[Kind];
type PlanCommand = Command<CommandKind>;

type CommandChecks = {
  readonly [Kind in CommandKind]: (state: PlanState, command: Command<Kind>, actor: Actor) => LegalOutcome;
};

interface StepRule {
  readonly actorKind: Actor["kind"];
  readonly actorRefusal: string;
  readonly status: StepStatus;
  readonly statusRefusal: (status: StepStatus) => string;
  readonly stepKey: string;
}

const ZERO = 0;

function handedRun(state: PlanState, stepKey: string): StepRun | null {
  if (!state.handedSteps.some((step) => step.key === stepKey)) {
    return null;
  }
  return state.stepRuns.find((item) => item.key === stepKey) ?? null;
}

function checkStep(state: PlanState, actor: Actor, rule: StepRule): LegalOutcome {
  if (actor.kind !== rule.actorKind) {
    return no(rule.actorRefusal);
  }
  const run = handedRun(state, rule.stepKey);
  if (!run) {
    return no("step is not in the handed-over revision");
  }
  if (run.status !== rule.status) {
    return no(rule.statusRefusal(run.status));
  }
  return ok();
}

function checkImplement(state: PlanState, command: Command<"implement">, actor: Actor): LegalOutcome {
  const outcome = checkStep(state, actor, {
    actorKind: "router",
    actorRefusal: "only the router can implement",
    status: "pending",
    statusRefusal: (status) => `cannot implement a ${status} step`,
    stepKey: command.stepKey,
  });
  if (!outcome.ok) {
    return outcome;
  }
  if (!dependenciesSettled(state, command.stepKey)) {
    return no("step dependencies are not done or awaiting_merge");
  }
  return ok();
}

function checkInstruct(state: PlanState, command: Command<"instruct">, actor: Actor): LegalOutcome {
  if (actor.kind !== "judge") {
    return no("only the judge can instruct");
  }
  const run = handedRun(state, command.stepKey);
  if (!run) {
    return no("step is not in the handed-over revision");
  }
  if (run.status === "done") {
    return no("cannot instruct a done step");
  }
  return ok();
}

function checkRework(state: PlanState, command: Command<"rework">, actor: Actor): LegalOutcome {
  if (actor.kind === "judge") {
    return checkStep(state, actor, {
      actorKind: "judge",
      actorRefusal: "only the judge or an agent can rework",
      status: "changes_requested",
      statusRefusal: (status) => `cannot rework a ${status} step`,
      stepKey: command.stepKey,
    });
  }
  if (actor.kind === "agent") {
    return trialStep(
      state,
      { ...command, action: { kind: "rework" }, expectedVersion: command.expectedVersion },
      actor,
    );
  }
  return no("only the judge or an agent can rework");
}

function checkEscalation(state: PlanState, command: Command<"decide_escalation">, actor: Actor): LegalOutcome {
  return trialPlan(state, { decision: command.decision ?? "revise", kind: "decide_escalation" }, actor);
}

function checkPlanning(state: PlanState, command: Command<"plan" | "revise">, actor: Actor): LegalOutcome {
  if (actor.kind !== "judge") {
    return no(`only the judge can ${command.kind}`);
  }
  if (planningActionKind(state) === command.kind) {
    return ok();
  }
  if (command.kind === "plan") {
    return no("planning is not the next action");
  }
  return no("revising is not the next action");
}

function checkReplan(_state: PlanState, _command: Command<"replan">, actor: Actor): LegalOutcome {
  if (actor.kind !== "judge") {
    return no("only the judge can replan");
  }
  return ok();
}

function checkUnpause(_state: PlanState, _command: Command<"unpause">, actor: Actor): LegalOutcome {
  if (actor.kind === "owner") {
    return ok();
  }
  if (actor.kind === "judge" && actor.onBehalfOfOwner === true) {
    return ok();
  }
  return no("only the host owner can unpause");
}

function verifyCurrentRevision(state: PlanState): LegalOutcome {
  if (rejectedCurrent(state)) {
    return no("current revision was rejected");
  }
  if (hasUnincorporatedAnswer(state)) {
    return no("an answer is not incorporated");
  }
  if (currentValidations(state).length > ZERO) {
    return no("current revision is already validated");
  }
  return ok();
}

function verifyAsRouter(state: PlanState): LegalOutcome {
  if (state.plan.status !== "draft") {
    return no(`cannot verify a ${state.plan.status} plan`);
  }
  if (state.questions.some(isOpenQuestion)) {
    return no("an open question blocks verify");
  }
  if (state.plan.currentRev <= ZERO) {
    return no("plan has no revision to verify");
  }
  return verifyCurrentRevision(state);
}

function checkVerify(state: PlanState, command: Command<"verify">, actor: Actor): LegalOutcome {
  if (actor.kind === "router") {
    return verifyAsRouter(state);
  }
  if (actor.kind === "agent" || actor.kind === "judge") {
    return trialPlan(state, { findings: [], kind: "validate", rev: command.rev ?? state.plan.currentRev }, actor);
  }
  return no("only the router, a judge or an agent can verify");
}

function checkAnswer(state: PlanState, command: Command<"answer" | "answer_question">, actor: Actor): LegalOutcome {
  return trialPlan(state, { answer: "answer", kind: "answer", number: command.question }, actor);
}

function checkTrialStep(state: PlanState, command: Command<TrialStepKind>, actor: Actor): LegalOutcome {
  return trialStep(state, { ...command, action: { kind: command.kind } }, actor);
}

const CHECKS: CommandChecks = {
  answer: checkAnswer,
  answer_question: checkAnswer,
  approve: (state, command, actor) => trialPlan(state, { kind: "approve", rev: command.rev }, actor),
  approve_review: checkTrialStep,
  close: (state, _command, actor) => trialPlan(state, { kind: "close" }, actor),
  comment_review: checkTrialStep,
  decide_escalation: checkEscalation,
  fail: checkTrialStep,
  feedback: checkTrialStep,
  force_submit: (state, _command, actor) => trialPlan(state, { kind: "force_submit" }, actor),
  hand_over: (state, command, actor) => trialPlan(state, { kind: "hand_over", rev: command.rev }, actor),
  implement: checkImplement,
  instruct: checkInstruct,
  merge: (state, command, actor) =>
    checkStep(state, actor, {
      actorKind: "owner",
      actorRefusal: "only a person can merge",
      status: "awaiting_merge",
      statusRefusal: (status) => `cannot merge a ${status} step`,
      stepKey: command.stepKey,
    }),
  merged: checkTrialStep,
  plan: checkPlanning,
  question: (state, command, actor) =>
    trialPlan(state, { kind: "question", options: command.options, text: command.text }, actor),
  reject: (state, command, actor) => trialPlan(state, { kind: "reject", rev: command.rev }, actor),
  release: checkTrialStep,
  replan: checkReplan,
  request_changes: checkTrialStep,
  retry: checkTrialStep,
  review: (state, command, actor) =>
    checkStep(state, actor, {
      actorKind: "router",
      actorRefusal: "only the router can request a review",
      status: "ready_for_review",
      statusRefusal: (status) => `cannot review a ${status} step`,
      stepKey: command.stepKey,
    }),
  review_start: checkTrialStep,
  revise: checkPlanning,
  rework: checkRework,
  skip: (state, command, actor) => trialPlan(state, { kind: "skip", reason: command.reason }, actor),
  start: checkTrialStep,
  step_failed: (state, command, actor) =>
    checkStep(state, actor, {
      actorKind: "owner",
      actorRefusal: "only a person can act on a failed step",
      status: "failed",
      statusRefusal: () => "step is not failed",
      stepKey: command.stepKey,
    }),
  submit: (state, _command, actor) => trialPlan(state, { kind: "submit" }, actor),
  submit_for_review: (state, command, actor) =>
    trialStep(state, { ...command, action: { kind: "submit_for_review", prUrl: command.prUrl } }, actor),
  unpause: checkUnpause,
  verify: checkVerify,
};

function checkCommand<Kind extends CommandKind>(state: PlanState, command: Command<Kind>, actor: Actor): LegalOutcome {
  return CHECKS[command.kind](state, command, actor);
}

function isLegal(state: PlanState, action: PlanCommand, actor: Actor): LegalOutcome {
  if (state.plan.status === "closed" || state.plan.status === "skipped") {
    return no(`plan is ${state.plan.status}`);
  }
  return checkCommand(state, action, actor);
}

export type { PlanCommand };
export { isLegal };
