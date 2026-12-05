import type { NextAction, PlanState, StepRun } from "./contract.ts";
import { escalationDue } from "./plan-moves.ts";
import { isOpenQuestion } from "./questions.ts";

const ZERO = 0;

export function rejectedCurrent(state: PlanState): boolean {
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

export function currentValidations(state: PlanState): PlanState["validations"] {
  return state.validations.filter((validation) => validation.rev === state.plan.currentRev);
}

export function hasUnincorporatedAnswer(state: PlanState): boolean {
  return state.questions.some((question) => question.answer !== null && question.incorporatedIn === null);
}

export type PlanningActionKind = "decide_escalation" | "plan" | "revise" | "verify" | "submit";

export function planningActionKind(state: PlanState): PlanningActionKind | null {
  if (state.plan.status !== "draft" || state.questions.some((question) => isOpenQuestion(question))) {
    return null;
  }
  if (escalationDue(state)) {
    return "decide_escalation";
  }
  if (state.plan.currentRev <= ZERO) {
    return "plan";
  }
  if (rejectedCurrent(state) || hasUnincorporatedAnswer(state)) {
    return "revise";
  }
  const validations = currentValidations(state);
  if (validations.length === ZERO) {
    return "verify";
  }
  if (validations.some((validation) => validation.verdict === "not_ready") && !forcedCurrent(state)) {
    return "revise";
  }
  return "submit";
}

export function dependenciesSettled(state: PlanState, stepKey: string): boolean {
  const def = state.handedSteps.find((step) => step.key === stepKey);
  if (def === undefined) {
    return false;
  }
  return def.dependsOn.every((key) => {
    const dep: StepRun | undefined = state.stepRuns.find((run) => run.key === key);
    return dep !== undefined && (dep.status === "done" || dep.status === "awaiting_merge");
  });
}

export function nextActions(state: PlanState): NextAction[] {
  const { plan } = state;
  if (plan.status === "closed" || plan.status === "skipped") {
    return [];
  }
  const out: NextAction[] = [];
  for (const question of state.questions) {
    if (isOpenQuestion(question)) {
      out.push({ kind: "answer_question", question: question.number, takenBy: "person" });
    }
  }
  if (plan.status === "pending_approval") {
    out.push({ kind: "approve", takenBy: "person" });
  }
  const planning = planningActionKind(state);
  if (planning === "decide_escalation") {
    out.push({ kind: "decide_escalation", takenBy: "person" });
  } else if (planning === "plan" || planning === "revise") {
    out.push({ kind: planning, takenBy: "judge" });
  } else if (planning === "verify" || planning === "submit") {
    out.push({ kind: planning, takenBy: "router" });
  }
  if (plan.status === "approved" && plan.handedOverRev !== plan.approvedRev) {
    out.push({ kind: "hand_over", takenBy: "person" });
  }
  for (const def of state.handedSteps) {
    const run = state.stepRuns.find((item) => item.key === def.key);
    if (run === undefined) {
      continue;
    }
    if (run.status === "pending" && dependenciesSettled(state, def.key)) {
      out.push({ kind: "implement", stepKey: def.key, takenBy: "router" });
    } else if (run.status === "ready_for_review") {
      out.push({ kind: "review", stepKey: def.key, takenBy: "router" });
    } else if (run.status === "changes_requested") {
      out.push({ kind: "rework", stepKey: def.key, takenBy: "judge" });
    } else if (run.status === "awaiting_merge") {
      out.push({ kind: "merge", stepKey: def.key, takenBy: "person" });
    } else if (run.status === "failed") {
      out.push({ kind: "step_failed", stepKey: def.key, takenBy: "person" });
    }
  }
  if (
    plan.status === "approved" &&
    plan.approvedRev !== null &&
    plan.handedOverRev === plan.approvedRev &&
    state.handedSteps.every((def) => {
      const run = state.stepRuns.find((item) => item.key === def.key);
      return run?.status === "done";
    })
  ) {
    out.push({ kind: "close", takenBy: "router" });
  }
  return out;
}
