import type { NextAction, PlanState, StepStatus } from "./contract.ts";
import { escalationDue, hasOpenBlocker } from "./plan-moves.ts";
import { hasOpenQuestion, isOpenQuestion } from "./questions.ts";

const ZERO = 0;

function rejectedCurrent(state: PlanState): boolean {
  return state.decisions.some(
    (decision) =>
      decision.rev === state.plan.currentRev &&
      (decision.kind === "reject" || (decision.kind === "decide_escalation" && decision.reason === "revise")),
  );
}

function forcedCurrent(state: PlanState): boolean {
  return state.decisions.some(
    (decision) =>
      decision.rev === state.plan.currentRev &&
      (decision.kind === "force_submit" || (decision.kind === "decide_escalation" && decision.reason === "submit")),
  );
}

function currentValidations(state: PlanState): PlanState["validations"] {
  return state.validations.filter((validation) => validation.rev === state.plan.currentRev);
}

function hasUnincorporatedAnswer(state: PlanState): boolean {
  return state.questions.some((question) => question.answer !== null && question.incorporatedIn === null);
}

type PlanningActionKind = "decide_escalation" | "plan" | "revise" | "verify" | "submit";

function canPlan(state: PlanState): boolean {
  return state.plan.status === "draft" && !hasOpenQuestion(state);
}

function needsRevision(state: PlanState): boolean {
  return rejectedCurrent(state) || hasUnincorporatedAnswer(state);
}

function verifiedAction(state: PlanState): PlanningActionKind {
  const validations = currentValidations(state);
  if (validations.length === ZERO) {
    return "verify";
  }
  if (hasOpenBlocker(state, state.plan.currentRev)) {
    return "revise";
  }
  if (validations.some((validation) => validation.verdict === "not_ready") && !forcedCurrent(state)) {
    return "revise";
  }
  return "submit";
}

function planningActionKind(state: PlanState): PlanningActionKind | null {
  if (!canPlan(state)) {
    return null;
  }
  if (escalationDue(state)) {
    return "decide_escalation";
  }
  if (state.plan.currentRev <= ZERO) {
    return "plan";
  }
  if (needsRevision(state)) {
    return "revise";
  }
  return verifiedAction(state);
}

function settled(status: StepStatus): boolean {
  return status === "done" || status === "awaiting_merge";
}

function dependenciesSettled(state: PlanState, stepKey: string): boolean {
  const def = state.handedSteps.find((step) => step.key === stepKey);
  if (!def) {
    return false;
  }
  return def.dependsOn.every((key) => {
    const dep = state.stepRuns.find((run) => run.key === key);
    if (!dep) {
      return false;
    }
    return settled(dep.status);
  });
}

const PLANNING_ACTIONS = {
  decide_escalation: { kind: "decide_escalation", takenBy: "person" },
  plan: { kind: "plan", takenBy: "judge" },
  revise: { kind: "revise", takenBy: "judge" },
  submit: { kind: "submit", takenBy: "router" },
  verify: { kind: "verify", takenBy: "router" },
} satisfies Readonly<Record<PlanningActionKind, NextAction>>;

const STEP_ACTIONS: Readonly<Partial<Record<StepStatus, Pick<NextAction, "kind" | "takenBy">>>> = {
  awaiting_merge: { kind: "merge", takenBy: "person" },
  changes_requested: { kind: "rework", takenBy: "judge" },
  failed: { kind: "step_failed", takenBy: "person" },
  pending: { kind: "implement", takenBy: "router" },
  ready_for_review: { kind: "review", takenBy: "router" },
};

function actionsForStep(state: PlanState, stepKey: string): NextAction[] {
  const run = state.stepRuns.find((item) => item.key === stepKey);
  if (!run) {
    return [];
  }
  if (run.status === "pending" && !dependenciesSettled(state, stepKey)) {
    return [];
  }
  const action = STEP_ACTIONS[run.status];
  if (!action) {
    return [];
  }
  return [{ kind: action.kind, stepKey, takenBy: action.takenBy }];
}

function canClose(state: PlanState): boolean {
  const { plan } = state;
  return (
    plan.status === "approved" &&
    plan.approvedRev !== null &&
    plan.handedOverRev === plan.approvedRev &&
    state.handedSteps.every((def) => {
      const run = state.stepRuns.find((item) => item.key === def.key);
      if (!run) {
        return false;
      }
      return run.status === "done";
    })
  );
}

function approvalAction(state: PlanState): NextAction[] {
  const { plan } = state;
  if (plan.status === "pending_approval") {
    if (hasOpenBlocker(state, plan.currentRev)) {
      return [];
    }
    return [{ kind: "approve", takenBy: "person" }];
  }
  if (plan.approvedRev === null || hasOpenBlocker(state, plan.approvedRev)) {
    return [];
  }
  return [{ kind: "hand_over", takenBy: "person" }];
}

function planActions(state: PlanState): NextAction[] {
  const { plan } = state;
  if (plan.status === "pending_approval" || (plan.status === "approved" && plan.handedOverRev !== plan.approvedRev)) {
    return approvalAction(state);
  }
  const planning = planningActionKind(state);
  if (planning === null) {
    return [];
  }
  return [{ ...PLANNING_ACTIONS[planning] }];
}

function nextActions(state: PlanState): NextAction[] {
  const { plan } = state;
  if (plan.status === "closed" || plan.status === "skipped") {
    return [];
  }
  const questions = state.questions.filter((question) => isOpenQuestion(question));
  const out: NextAction[] = [
    ...questions.map((question): NextAction => ({
      kind: "answer_question",
      question: question.number,
      takenBy: "person",
    })),
    ...planActions(state),
    ...state.handedSteps.flatMap((step) => actionsForStep(state, step.key)),
  ];
  if (canClose(state)) {
    out.push({ kind: "close", takenBy: "router" });
  }
  return out;
}

export {
  currentValidations,
  dependenciesSettled,
  hasUnincorporatedAnswer,
  nextActions,
  planningActionKind,
  rejectedCurrent,
};
