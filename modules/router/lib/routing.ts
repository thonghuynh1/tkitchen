import type { NextAction, PlanId, PlanState, RunId, WorkId, WorkRole, WorkRun } from "../../plans/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import type { RunFinishedMeta } from "../../triggers/index.ts";
import { isChatEntryId } from "../../chat/index.ts";
import { isWorkId } from "../../plans/index.ts";

const ID_HEX_START = 0;
const ID_HEX_LENGTH = 32;
const INITIAL_REV = 0;
const { createHash } = process.getBuiltinModule("node:crypto");

interface RouterWorkSpec {
  readonly attempt: number;
  readonly planId: PlanId;
  readonly rev: number;
  readonly role: WorkRole;
  readonly stepKey: string | null;
}

type MechanicalWorkRole = "verifier" | "implementer" | "reviewer";

function sha256HexPrefix(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(ID_HEX_START, ID_HEX_LENGTH);
}

function routerWorkId(spec: RouterWorkSpec): WorkId {
  const payload = `router-work\0${spec.planId}\0${spec.role}\0${spec.stepKey ?? ""}\0${String(spec.rev)}\0${String(spec.attempt)}`;
  const raw = sha256HexPrefix(payload);
  if (!isWorkId(raw)) {
    throw new Error("generated router work id is invalid");
  }
  return raw;
}

function routerRequester(attempt: number): string {
  return `router:${String(attempt)}`;
}

function routerNoteId(runId: RunId): ChatEntryId {
  const raw = sha256HexPrefix(`router-note\0${runId}`);
  if (!isChatEntryId(raw)) {
    throw new Error("generated router note id is invalid");
  }
  return raw;
}

function hasNotReadyValidation(state: PlanState): boolean {
  return state.validations.some(
    (validation) => validation.rev === state.plan.currentRev && validation.verdict === "not_ready",
  );
}

function stepRequestedChanges(state: PlanState, stepKey: string | null): boolean {
  if (stepKey === null) {
    return false;
  }
  const found = state.stepRuns.find((item) => item.key === stepKey);
  if (found) {
    return found.status === "changes_requested";
  }
  return false;
}

type RunQuestionWindow = Pick<WorkRun, "questionsAtEnd" | "questionsAtStart">;

function openedDuringRun(number: number, run: RunQuestionWindow | null): boolean {
  if (run === null) {
    return true;
  }
  return number > run.questionsAtStart && (run.questionsAtEnd === null || number <= run.questionsAtEnd);
}

function leftNewOpenQuestion(state: PlanState, run: RunQuestionWindow | null): boolean {
  return state.questions.some((question) => question.answer === null && openedDuringRun(question.number, run));
}

function roleHasFindings(meta: Readonly<RunFinishedMeta>, state: PlanState, run: RunQuestionWindow | null): boolean {
  if (meta.role === "verifier") {
    return hasNotReadyValidation(state);
  }
  if (meta.role === "reviewer") {
    return stepRequestedChanges(state, meta.stepKey);
  }
  if (meta.role === "planner") {
    return leftNewOpenQuestion(state, run);
  }
  return false;
}

function shouldWakeJudge(
  meta: Readonly<RunFinishedMeta>,
  state: PlanState | null,
  run: RunQuestionWindow | null,
): boolean {
  if (meta.outcome === "failed" || meta.outcome === "concern") {
    return true;
  }
  if (state === null) {
    return false;
  }
  return roleHasFindings(meta, state, run);
}

function stepLabel(stepKey: string | null): string {
  if (stepKey === null) {
    return "Step";
  }
  return `Step ${stepKey}`;
}

function formatPlannerNote(state: PlanState | null): string {
  if (state === null) {
    return "Planner finished.";
  }
  if (state.plan.currentRev > INITIAL_REV) {
    return `Plan draft rev ${String(state.plan.currentRev)} saved; queued verification.`;
  }
  return "Planner finished.";
}

function formatVerifierNote(state: PlanState | null): string {
  if (state === null) {
    return "Verifier finished.";
  }
  if (state.plan.status === "pending_approval") {
    return `Plan rev ${String(state.plan.currentRev)} verified ready and submitted for approval.`;
  }
  return "Verifier finished.";
}

function formatReviewerNote(stepKey: string | null, state: PlanState | null): string {
  const label = stepLabel(stepKey);
  if (state === null) {
    return `${label} review finished.`;
  }
  if (state.plan.status === "closed") {
    return `${label} review finished; plan closed.`;
  }
  return `${label} review finished.`;
}

function formatCleanNote(meta: Readonly<RunFinishedMeta>, state: PlanState | null): string {
  switch (meta.role) {
    case "planner": {
      return formatPlannerNote(state);
    }
    case "verifier": {
      return formatVerifierNote(state);
    }
    case "implementer": {
      return `${stepLabel(meta.stepKey)} implementation finished.`;
    }
    case "reviewer": {
      return formatReviewerNote(meta.stepKey, state);
    }
    default: {
      return `Run ${meta.runId} finished cleanly.`;
    }
  }
}

function workActionRole(action: Readonly<NextAction>): MechanicalWorkRole | null {
  if (action.kind === "verify") {
    return "verifier";
  }
  if (action.kind === "implement") {
    return "implementer";
  }
  if (action.kind === "review") {
    return "reviewer";
  }
  return null;
}

function workActionKey(role: MechanicalWorkRole, stepKey: string | null, rev: number): string {
  return `${role}\0${stepKey ?? ""}\0${String(rev)}`;
}

function mechanicalWorkRev(role: MechanicalWorkRole, state: PlanState): number {
  if (role === "verifier") {
    return state.plan.currentRev;
  }
  return state.plan.handedOverRev ?? state.plan.currentRev;
}

export type { MechanicalWorkRole };
export {
  formatCleanNote,
  mechanicalWorkRev,
  routerNoteId,
  routerRequester,
  routerWorkId,
  shouldWakeJudge,
  workActionKey,
  workActionRole,
};
