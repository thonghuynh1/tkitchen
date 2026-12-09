import type {
  Plan,
  PlanDecision,
  PlanDecisionKind,
  PlanDraft,
  PlanId,
  PlanLifecycle,
  PlanQuestion,
  PlanStatus,
  PlanStepDraft,
  PlanValidation,
  StepRun,
  StepStatus,
} from "../contract.ts";
import {
  firstRow,
  intCol,
  nullableIntCol,
  nullableTextCol,
  prepareStatement,
  rowsOf,
  textCol,
} from "./plan-store-columns.ts";
import type { CardId } from "../../../cards/index.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Row } from "./plan-store-columns.ts";
import { isCardId } from "../../../cards/index.ts";
import { isPlanId } from "../contract.ts";

const ZERO = 0;

const PLAN_COLUMNS =
  "id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at";

const STEP_STATUSES: ReadonlySet<string> = new Set<StepStatus>([
  "pending",
  "in_progress",
  "ready_for_review",
  "in_review",
  "changes_requested",
  "awaiting_merge",
  "done",
  "failed",
]);
const PLAN_STATUSES: ReadonlySet<string> = new Set<PlanStatus>([
  "draft",
  "pending_approval",
  "approved",
  "skipped",
  "closed",
]);
const DECISION_KINDS: ReadonlySet<string> = new Set<PlanDecisionKind>([
  "approve",
  "reject",
  "force_submit",
  "hand_over",
  "skip",
  "close",
  "decide_escalation",
]);

function isStepStatus(value: string): value is StepStatus {
  return STEP_STATUSES.has(value);
}
function isPlanStatus(value: string): value is PlanStatus {
  return PLAN_STATUSES.has(value);
}
function isDecisionKind(value: string): value is PlanDecisionKind {
  return DECISION_KINDS.has(value);
}

function parseTextList(raw: string, name: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new TypeError(`stored ${name} is malformed`);
  }
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") {
      throw new TypeError(`stored ${name} is malformed`);
    }
    out.push(item);
  }
  return out;
}

function validationFromRow(row: Row): PlanValidation {
  const verdict = textCol(row, "verdict");
  if (verdict !== "ready" && verdict !== "not_ready") {
    throw new Error("stored plan validation is malformed");
  }
  return {
    at: textCol(row, "at"),
    concerns: textCol(row, "concerns"),
    rev: intCol(row, "rev"),
    session: textCol(row, "session"),
    verdict,
  };
}

function runFromRow(row: Row): StepRun {
  const status = textCol(row, "status");
  if (!isStepStatus(status)) {
    throw new Error("stored plan step run is malformed");
  }
  return {
    key: textCol(row, "key"),
    notes: nullableTextCol(row, "notes"),
    prUrl: nullableTextCol(row, "pr_url"),
    releases: intCol(row, "releases"),
    reviewSession: nullableTextCol(row, "review_session"),
    session: nullableTextCol(row, "session"),
    status,
    verdicts: intCol(row, "verdicts"),
    version: intCol(row, "version"),
  };
}

function decisionFromRow(row: Row): PlanDecision {
  const kind = textCol(row, "kind");
  if (!isDecisionKind(kind)) {
    throw new Error("stored plan decision is malformed");
  }
  return {
    at: textCol(row, "at"),
    by: textCol(row, "by"),
    kind,
    reason: nullableTextCol(row, "reason"),
    rev: nullableIntCol(row, "rev"),
    seq: intCol(row, "seq"),
  };
}

function readRevision(db: DatabaseSync, planId: PlanId, rev: number): PlanDraft {
  const row = firstRow(
    prepareStatement(db, "SELECT body FROM plan_revision WHERE plan_id = ? AND number = ?").all(planId, rev),
  );
  if (row === null) {
    throw new Error("stored plan revision is missing");
  }
  const stepRows = rowsOf(
    prepareStatement(
      db,
      "SELECT key, title, repo, depends_on, substeps FROM plan_step WHERE plan_id = ? AND rev = ? ORDER BY position ASC",
    ).all(planId, rev),
  );
  return {
    body: textCol(row, "body"),
    steps: stepRows.map((stepRow) => ({
      dependsOn: parseTextList(textCol(stepRow, "depends_on"), "depends_on"),
      key: textCol(stepRow, "key"),
      repo: nullableTextCol(stepRow, "repo"),
      substeps: parseTextList(textCol(stepRow, "substeps"), "substeps"),
      title: textCol(stepRow, "title"),
    })),
  };
}

function planFromRow(db: DatabaseSync, row: Row): Plan {
  const rawPlanId = textCol(row, "id");
  const rawCardId = textCol(row, "card_id");
  const status = textCol(row, "status");
  if (!isPlanId(rawPlanId) || !isCardId(rawCardId) || !isPlanStatus(status)) {
    throw new Error("stored plan row is malformed");
  }
  const currentRev = intCol(row, "current_rev");
  let revision: PlanDraft | null = null;
  if (currentRev > ZERO) {
    revision = readRevision(db, rawPlanId, currentRev);
  }
  return {
    approvedRev: nullableIntCol(row, "approved_rev"),
    cardId: rawCardId,
    currentHash: nullableTextCol(row, "current_hash"),
    currentRev,
    endedAt: nullableTextCol(row, "ended_at"),
    handedOverRev: nullableIntCol(row, "handed_over_rev"),
    id: rawPlanId,
    openedAt: textCol(row, "opened_at"),
    openedBy: textCol(row, "opened_by"),
    repo: nullableTextCol(row, "repo"),
    revision,
    skipReason: nullableTextCol(row, "skip_reason"),
    status,
  };
}

function readPlan(db: DatabaseSync, planId: PlanId): Plan | null {
  const row = firstRow(prepareStatement(db, `SELECT ${PLAN_COLUMNS} FROM plan WHERE id = ?`).all(planId));
  if (row === null) {
    return null;
  }
  return planFromRow(db, row);
}

function readQuestions(db: DatabaseSync, planId: PlanId): PlanQuestion[] {
  const rows = rowsOf(
    prepareStatement(
      db,
      "SELECT number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in FROM plan_question WHERE plan_id = ? ORDER BY number ASC",
    ).all(planId),
  );
  return rows.map((row) => ({
    answer: nullableTextCol(row, "answer"),
    answeredAt: nullableTextCol(row, "answered_at"),
    answeredBy: nullableTextCol(row, "answered_by"),
    assumption: nullableTextCol(row, "assumption"),
    incorporatedIn: nullableIntCol(row, "incorporated_in"),
    number: intCol(row, "number"),
    options: parseTextList(textCol(row, "options"), "options"),
    recommended: nullableTextCol(row, "recommended"),
    text: textCol(row, "text"),
  }));
}

function readValidations(db: DatabaseSync, planId: PlanId): PlanValidation[] {
  const validationRows = rowsOf(
    prepareStatement(
      db,
      "SELECT rev, session, verdict, concerns, at FROM plan_validation WHERE plan_id = ? ORDER BY rev ASC, at ASC, session ASC",
    ).all(planId),
  );
  return validationRows.map((row) => validationFromRow(row));
}

function readDecisionRows(db: DatabaseSync, planId: PlanId): Row[] {
  const sql = "SELECT seq, kind, rev, by, reason, at FROM plan_decision WHERE plan_id = ? ORDER BY seq ASC";
  return rowsOf(prepareStatement(db, sql).all(planId));
}

function readRuns(db: DatabaseSync, planId: PlanId): StepRun[] {
  const sql =
    "SELECT key, status, session, review_session, pr_url, notes, releases, verdicts, version FROM plan_step_run WHERE plan_id = ? ORDER BY key ASC";
  return rowsOf(prepareStatement(db, sql).all(planId)).map((row) => runFromRow(row));
}

function writtenBySession(db: DatabaseSync, plan: Plan): string | null {
  if (plan.currentRev > ZERO) {
    const sql = "SELECT written_by_session FROM plan_revision WHERE plan_id = ? AND number = ?";
    const row = firstRow(prepareStatement(db, sql).all(plan.id, plan.currentRev));
    if (row === null) {
      throw new Error("stored plan revision is missing");
    }
    return nullableTextCol(row, "written_by_session");
  }
  return null;
}

function handedSteps(db: DatabaseSync, plan: Plan): readonly PlanStepDraft[] {
  if (plan.handedOverRev === null) {
    return [];
  }
  if (plan.handedOverRev === plan.currentRev && plan.revision !== null) {
    return plan.revision.steps;
  }
  return readRevision(db, plan.id, plan.handedOverRev).steps;
}

function readLifecycle(db: DatabaseSync, plan: Plan): PlanLifecycle {
  const validations = readValidations(db, plan.id);
  const decisionRows = readDecisionRows(db, plan.id);
  const stepRuns = readRuns(db, plan.id);
  const currentWrittenBySession = writtenBySession(db, plan);
  return {
    currentWrittenBySession,
    decisions: decisionRows.map((row) => decisionFromRow(row)),
    handedSteps: handedSteps(db, plan),
    plan,
    questions: readQuestions(db, plan.id),
    stepRuns,
    validations,
  };
}

function currentStepVersion(db: DatabaseSync, planId: PlanId, key: string): number {
  const sql = "SELECT version FROM plan_step_run WHERE plan_id = ? AND key = ?";
  const row = firstRow(prepareStatement(db, sql).all(planId, key));
  if (row === null) {
    throw new Error("step run is missing");
  }
  return intCol(row, "version");
}

function readOpenPlan(db: DatabaseSync, cardId: CardId): Plan | null {
  const sql = `SELECT ${PLAN_COLUMNS} FROM plan WHERE card_id = ? AND status NOT IN ('closed','skipped') LIMIT 1`;
  const row = firstRow(prepareStatement(db, sql).all(cardId));
  if (row === null) {
    return null;
  }
  return planFromRow(db, row);
}

export { currentStepVersion, readLifecycle, readOpenPlan, readPlan, readQuestions };
export { prepareStatement } from "./plan-store-columns.ts";
