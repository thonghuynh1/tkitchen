import type { PlanId, PlanState } from "../../plans/index.ts";
import type { JudgePlans } from "./contract.ts";
import { PLAN_LOOP } from "../../plans/index.ts";
import type { WorkPlanMove } from "./plan-outbox-actions.ts";
import { chooseResume } from "./resume-choice.ts";

const EMPTY_COUNT = 0;
const DEFAULT_RUNNER_PROGRAM = "pi";

function reviseAnswersLines(state: PlanState): readonly string[] {
  return state.questions
    .filter((question) => question.answer !== null && question.incorporatedIn === null)
    .map((question) => `Q${String(question.number)}: ${question.answer ?? ""}`);
}

function reviseFindingLines(state: PlanState): readonly string[] {
  const rev = state.plan.currentRev;
  return state.validations
    .filter((validation) => validation.rev === rev)
    .flatMap((validation) => validation.findings)
    .filter((finding) => finding.addressedRev === null && finding.ignoredReason === null)
    .map((finding) => `${String(finding.rev)}.${String(finding.number)} (${finding.level}): ${finding.text}`);
}

function reviseSections(base: string | null, state: PlanState): readonly string[] {
  const parts: string[] = [];
  if (base !== null && base.trim() !== "") {
    parts.push(base);
  }
  const answers = reviseAnswersLines(state);
  if (answers.length > EMPTY_COUNT) {
    parts.push(`Answers:\n${answers.join("\n")}`);
  }
  const findings = reviseFindingLines(state);
  if (findings.length > EMPTY_COUNT) {
    parts.push(`Findings to address:\n${findings.join("\n")}`);
  }
  return parts;
}

function reviseBrief(move: WorkPlanMove, state: PlanState): string | null {
  const base = move.brief ?? null;
  if (move.kind !== "revise") {
    return base;
  }
  const parts = reviseSections(base, state);
  if (parts.length === EMPTY_COUNT) {
    return null;
  }
  return parts.join("\n\n");
}

function resumeFromFor(plans: JudgePlans, move: WorkPlanMove, planId: PlanId): string | null {
  if (move.kind !== "revise" || typeof plans.lastFinishedPlannerSession !== "function") {
    return null;
  }
  const last = plans.lastFinishedPlannerSession(planId);
  const program = plans.runnerProgram ?? DEFAULT_RUNNER_PROGRAM;
  const cap = plans.resumeCapTokens ?? PLAN_LOOP.resumeCapTokens;
  return chooseResume(last, program, cap);
}

function latestPlanState(plans: JudgePlans, planId: PlanId, fallback: PlanState): PlanState {
  if (typeof plans.loadState === "function") {
    return plans.loadState(planId) ?? fallback;
  }
  return fallback;
}

export { latestPlanState, resumeFromFor, reviseBrief };
