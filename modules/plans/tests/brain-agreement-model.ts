import { AT, ONE, SESSION_A, SESSION_B, ZERO, cardId, planId } from "./brain-agreement-actors.ts";
import type { Plan, PlanDecision, PlanDraft, PlanLifecycle, PlanStepDraft, PlanValidation, StepRun } from "../index.ts";
import { escalationDue, planHash } from "../index.ts";
import fixture from "./fixtures/model-states.json";

interface ModelRun {
  readonly releases: number;
  readonly session: string | null;
  readonly status: string;
  readonly verdicts: number;
}

interface ModelPlan {
  readonly approvedRev: number | null;
  readonly contents: readonly (string | null)[];
  readonly escalated: boolean;
  readonly forced: boolean;
  readonly handedOverRev: number | null;
  readonly incorporated: boolean;
  readonly question: string;
  readonly rejected: readonly boolean[];
  readonly rev: number;
  readonly runs: Readonly<Record<string, ModelRun>>;
  readonly status: string;
  readonly validation: readonly ({ readonly by: string; readonly verdict: string } | null)[];
  readonly writers: readonly (string | null)[];
}

const FIXTURE: readonly ModelPlan[] = fixture;
const STREAK = 3;
const TWO = 2;
const OPENED_BY = "github:1";
const PLAN_STATUSES: ReadonlySet<string> = new Set<Plan["status"]>([
  "approved",
  "draft",
  "pending_approval",
  "skipped",
  "closed",
]);
const RUN_STATUSES: ReadonlySet<string> = new Set<StepRun["status"]>([
  "awaiting_merge",
  "changes_requested",
  "done",
  "failed",
  "in_progress",
  "in_review",
  "pending",
  "ready_for_review",
]);

function isPlanStatus(status: string): status is Plan["status"] {
  return PLAN_STATUSES.has(status);
}

function isRunStatus(status: string): status is StepRun["status"] {
  return RUN_STATUSES.has(status);
}

function stepsOf(content: string | null): PlanStepDraft[] {
  if (content === "full") {
    return [
      { dependsOn: [], key: "s0", repo: null, substeps: [], title: "Step s0" },
      { dependsOn: ["s0"], key: "s1", repo: null, substeps: [], title: "Step s1" },
    ];
  }
  if (content === "short") {
    return [{ dependsOn: [], key: "s0", repo: null, substeps: [], title: "Step s0" }];
  }
  return [];
}

function sessionFor(name: string | null): string | null {
  if (name === "A") {
    return SESSION_A;
  }
  if (name === "B") {
    return SESSION_B;
  }
  return null;
}

function reviewSessionOf(status: StepRun["status"], holder: string | null): string | null {
  if (status !== "in_review") {
    return null;
  }
  if (holder === "B") {
    return SESSION_A;
  }
  return SESSION_B;
}

function effectiveRevision(model: ModelPlan): number {
  if (model.escalated) {
    return Math.max(model.rev, STREAK);
  }
  return model.rev;
}

function needsPadding(model: ModelPlan): boolean {
  return model.escalated && model.rev < STREAK;
}

function isPaddedRevision(model: ModelPlan, rev: number): boolean {
  return needsPadding(model) && rev >= model.contents.length && rev <= STREAK;
}

function revisionEntry(entries: readonly (string | null)[], model: ModelPlan, rev: number): string | null {
  if (isPaddedRevision(model, rev)) {
    return entries[model.rev] ?? null;
  }
  return entries[rev] ?? null;
}

function planAt(status: Plan["status"], rev: number, draft: PlanDraft | null): Plan {
  return {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash: draft && planHash(draft),
    currentRev: rev,
    endedAt: null,
    handedOverRev: null,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: OPENED_BY,
    repo: null,
    revision: draft,
    skipReason: null,
    status,
  };
}

function currentDraft(model: ModelPlan, rev: number): PlanDraft | null {
  if (rev > ZERO) {
    return { body: "Body", steps: stepsOf(revisionEntry(model.contents, model, rev)) };
  }
  return null;
}

function modelPlan(model: ModelPlan, rev: number): Plan {
  if (!isPlanStatus(model.status)) {
    throw new Error(`Unexpected plan status: ${model.status}`);
  }
  return {
    ...planAt(model.status, rev, currentDraft(model, rev)),
    approvedRev: model.approvedRev,
    handedOverRev: model.handedOverRev,
  };
}

function validationAt(rev: number, session: string, verdict: string): PlanValidation {
  if (verdict !== "ready" && verdict !== "not_ready") {
    throw new Error(`Unexpected validation verdict: ${verdict}`);
  }
  let findings: PlanValidation["findings"] = [];
  if (verdict === "not_ready") {
    findings = [{ addressedRev: null, ignoredReason: null, level: "blocker", number: ONE, rev, text: "blocker" }];
  }
  return { at: AT, findings, rev, session, verdict };
}

function missingInStreak(rev: number, validations: readonly PlanValidation[]): readonly number[] {
  return [rev, rev - ONE, rev - TWO].filter(
    (index) => index > ZERO && !validations.some((item) => item.rev === index && item.verdict === "not_ready"),
  );
}

function revisionValidations(model: ModelPlan): readonly PlanValidation[] {
  const validations: PlanValidation[] = [];
  for (const [index, entry] of model.validation.entries()) {
    if (entry !== null && index > ZERO) {
      validations.push(validationAt(index, sessionFor(entry.by) ?? SESSION_B, entry.verdict));
    }
  }
  return validations;
}

function modelValidations(model: ModelPlan, rev: number): readonly PlanValidation[] {
  const validations = revisionValidations(model);
  if (model.escalated) {
    return [
      ...validations,
      ...missingInStreak(rev, validations).map((index) => validationAt(index, SESSION_B, "not_ready")),
    ];
  }
  return validations;
}

function escalates(rev: number, decisions: readonly PlanDecision[], validations: readonly PlanValidation[]): boolean {
  return escalationDue({
    currentWrittenBySession: null,
    decisions,
    handedSteps: [],
    plan: planAt("draft", rev, null),
    questions: [],
    stepRuns: [],
    validations,
  });
}

function rejectedDecisions(rejected: readonly boolean[]): PlanDecision[] {
  const decisions: PlanDecision[] = [];
  for (const [index, wasRejected] of rejected.entries()) {
    if (wasRejected && index > ZERO) {
      decisions.push({ at: AT, by: OPENED_BY, kind: "reject", reason: null, rev: index, seq: decisions.length + ONE });
    }
  }
  return decisions;
}

function modelDecisions(
  model: ModelPlan,
  rev: number,
  validations: readonly PlanValidation[],
): readonly PlanDecision[] {
  const decisions = rejectedDecisions(model.rejected);
  if (model.forced) {
    decisions.push({ at: AT, by: OPENED_BY, kind: "force_submit", reason: null, rev, seq: decisions.length + ONE });
  }
  if (model.escalated && !escalates(rev, decisions, validations)) {
    return decisions.filter((decision) => decision.rev === null || decision.rev <= rev - STREAK);
  }
  return decisions;
}

function incorporation(model: ModelPlan, rev: number): number | null {
  if (model.incorporated) {
    return Math.max(rev, ONE);
  }
  return null;
}

function modelQuestions(model: ModelPlan, rev: number): PlanLifecycle["questions"] {
  if (model.question === "none") {
    return [];
  }
  const question = {
    answer: null,
    answeredAt: null,
    answeredBy: null,
    assumption: null,
    incorporatedIn: null,
    number: ONE,
    options: ["a"],
    recommended: null,
    text: "Which?",
  };
  if (model.question === "answered") {
    return [
      { ...question, answer: "a", answeredAt: AT, answeredBy: OPENED_BY, incorporatedIn: incorporation(model, rev) },
    ];
  }
  return [question];
}

function modelStepRun(key: string, modelRun: ModelRun): StepRun {
  if (!isRunStatus(modelRun.status)) {
    throw new Error(`Unexpected run status: ${modelRun.status}`);
  }
  return {
    key,
    notes: null,
    prUrl: null,
    releases: modelRun.releases,
    reviewSession: reviewSessionOf(modelRun.status, modelRun.session),
    session: sessionFor(modelRun.session),
    status: modelRun.status,
    verdicts: modelRun.verdicts,
    version: ZERO,
  };
}

function modelHandedSteps(model: ModelPlan): readonly PlanStepDraft[] {
  if (model.handedOverRev === null) {
    return [];
  }
  return stepsOf(revisionEntry(model.contents, model, model.handedOverRev));
}

function convert(model: ModelPlan): PlanLifecycle {
  const rev = effectiveRevision(model);
  const validations = modelValidations(model, rev);
  return {
    currentWrittenBySession: sessionFor(revisionEntry(model.writers, model, rev)),
    decisions: modelDecisions(model, rev, validations),
    handedSteps: modelHandedSteps(model),
    plan: modelPlan(model, rev),
    questions: modelQuestions(model, rev),
    stepRuns: Object.entries(model.runs).map(([key, run]: readonly [string, ModelRun]) => modelStepRun(key, run)),
    validations,
  };
}

export { FIXTURE, convert };
