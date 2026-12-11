import type {
  EnqueueWorkInput,
  RunOutcome,
  RunStatus,
  WorkRequest,
  WorkRole,
  WorkRun,
  WorkStatus,
} from "../work-contract.ts";
import type { PlanId, RunId, WorkId } from "../ids.ts";
import { firstRow, intCol, nullableIntCol, nullableTextCol, rowsOf, textCol } from "./plan-store-columns.ts";
import { isPlanId, isRunId, isWorkId } from "../ids.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Row } from "./plan-store-columns.ts";
import { createHash } from "node:crypto";

const ONE_ROW = 1;
const ZERO = 0;

const WORK_COLUMNS =
  "id, plan_id, role, step_key, rev, executor, resume_from, brief, requested_by, status, requested_at";
const RUN_COLUMNS =
  "id, work_id, plan_id, role, step_key, handle, status, outcome, concern, session_file, questions_at_start, questions_at_end, started_at, ended_at, trigger_emitted_at";
const WORK_ROW_ERROR = "stored plan work row is malformed";
const RUN_ROW_ERROR = "stored plan run row is malformed";

const WORK_ROLES: ReadonlySet<string> = new Set<WorkRole>(["planner", "verifier", "implementer", "reviewer"]);
const WORK_STATUSES: ReadonlySet<string> = new Set<WorkStatus>([
  "requested",
  "starting",
  "running",
  "finished",
  "failed",
]);
const RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>(["starting", "running", "finished", "failed"]);
const RUN_OUTCOMES: ReadonlySet<string> = new Set<RunOutcome>(["clean", "concern", "failed"]);

function hashRunToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function isWorkRole(value: string): value is WorkRole {
  return WORK_ROLES.has(value);
}

function isWorkStatus(value: string): value is WorkStatus {
  return WORK_STATUSES.has(value);
}

function isRunStatus(value: string): value is RunStatus {
  return RUN_STATUSES.has(value);
}

function isRunOutcome(value: string): value is RunOutcome {
  return RUN_OUTCOMES.has(value);
}

function planIdCol(row: Row, errorText: string): PlanId {
  const value = textCol(row, "plan_id");
  if (!isPlanId(value)) {
    throw new Error(errorText);
  }
  return value;
}

function workIdCol(row: Row, name: string, errorText: string): WorkId {
  const value = textCol(row, name);
  if (!isWorkId(value)) {
    throw new Error(errorText);
  }
  return value;
}

function runIdCol(row: Row, errorText: string): RunId {
  const value = textCol(row, "id");
  if (!isRunId(value)) {
    throw new Error(errorText);
  }
  return value;
}

function workRoleCol(row: Row, errorText: string): WorkRole {
  const value = textCol(row, "role");
  if (!isWorkRole(value)) {
    throw new Error(errorText);
  }
  return value;
}

function workStatusCol(row: Row, errorText: string): WorkStatus {
  const value = textCol(row, "status");
  if (!isWorkStatus(value)) {
    throw new Error(errorText);
  }
  return value;
}

function runStatusCol(row: Row, errorText: string): RunStatus {
  const value = textCol(row, "status");
  if (!isRunStatus(value)) {
    throw new Error(errorText);
  }
  return value;
}

function runOutcomeCol(row: Row, errorText: string): RunOutcome | null {
  const value = nullableTextCol(row, "outcome");
  if (value === null) {
    return null;
  }
  if (!isRunOutcome(value)) {
    throw new Error(errorText);
  }
  return value;
}

function workFromRow(row: Row): WorkRequest {
  return {
    brief: nullableTextCol(row, "brief"),
    executor: nullableTextCol(row, "executor"),
    id: workIdCol(row, "id", WORK_ROW_ERROR),
    planId: planIdCol(row, WORK_ROW_ERROR),
    requestedAt: textCol(row, "requested_at"),
    requestedBy: textCol(row, "requested_by"),
    resumeFrom: nullableTextCol(row, "resume_from"),
    rev: intCol(row, "rev"),
    role: workRoleCol(row, WORK_ROW_ERROR),
    status: workStatusCol(row, WORK_ROW_ERROR),
    stepKey: nullableTextCol(row, "step_key"),
  };
}

function runFromRow(row: Row): WorkRun {
  return {
    concern: nullableTextCol(row, "concern"),
    endedAt: nullableTextCol(row, "ended_at"),
    handle: nullableTextCol(row, "handle"),
    id: runIdCol(row, RUN_ROW_ERROR),
    outcome: runOutcomeCol(row, RUN_ROW_ERROR),
    planId: planIdCol(row, RUN_ROW_ERROR),
    questionsAtEnd: nullableIntCol(row, "questions_at_end"),
    questionsAtStart: intCol(row, "questions_at_start"),
    role: workRoleCol(row, RUN_ROW_ERROR),
    sessionFile: nullableTextCol(row, "session_file"),
    startedAt: textCol(row, "started_at"),
    status: runStatusCol(row, RUN_ROW_ERROR),
    stepKey: nullableTextCol(row, "step_key"),
    triggerEmittedAt: nullableTextCol(row, "trigger_emitted_at"),
    workId: workIdCol(row, "work_id", RUN_ROW_ERROR),
  };
}

function readWorkById(db: DatabaseSync, id: WorkId): WorkRequest | null {
  const row = firstRow(db.prepare(`SELECT ${WORK_COLUMNS} FROM plan_work WHERE id = ?`).all(id));
  if (row === null) {
    return null;
  }
  return workFromRow(row);
}

function readRunById(db: DatabaseSync, id: RunId): WorkRun | null {
  const row = firstRow(db.prepare(`SELECT ${RUN_COLUMNS} FROM plan_run WHERE id = ?`).all(id));
  if (row === null) {
    return null;
  }
  return runFromRow(row);
}

function readOpenWork(db: DatabaseSync, input: EnqueueWorkInput): WorkRequest | null {
  const row = firstRow(
    db
      .prepare(
        `SELECT ${WORK_COLUMNS} FROM plan_work WHERE plan_id = ? AND role = ? AND coalesce(step_key, '') = coalesce(?, '') AND rev = ? AND status IN ('requested','starting','running') ORDER BY requested_at ASC, id ASC LIMIT 1`,
      )
      .all(input.planId, input.role, input.stepKey, input.rev),
  );
  if (row === null) {
    return null;
  }
  return workFromRow(row);
}

function readRequestedWork(db: DatabaseSync, input: EnqueueWorkInput): WorkRequest | null {
  const row = firstRow(
    db
      .prepare(
        `SELECT ${WORK_COLUMNS} FROM plan_work WHERE requested_by = ? AND plan_id = ? AND role = ? AND coalesce(step_key, '') = coalesce(?, '') AND rev = ? ORDER BY requested_at ASC, id ASC LIMIT 1`,
      )
      .all(input.requestedBy, input.planId, input.role, input.stepKey, input.rev),
  );
  if (row === null) {
    return null;
  }
  return workFromRow(row);
}

function readMatchedWork(db: DatabaseSync, requestId: WorkId): WorkRequest | null {
  const row = firstRow(
    db
      .prepare(
        `SELECT ${WORK_COLUMNS} FROM plan_work WHERE EXISTS (SELECT 1 FROM json_each(matched_requests) WHERE value = ?) ORDER BY requested_at ASC, id ASC LIMIT 1`,
      )
      .all(requestId),
  );
  if (row === null) {
    return null;
  }
  return workFromRow(row);
}

function readNextWork(db: DatabaseSync): WorkRequest | null {
  const row = firstRow(
    db
      .prepare(
        "SELECT w.id, w.plan_id, w.role, w.step_key, w.rev, w.executor, w.resume_from, w.brief, w.requested_by, w.status, w.requested_at FROM plan_work w JOIN plan p ON p.id = w.plan_id WHERE w.status = 'requested' AND NOT EXISTS (SELECT 1 FROM work_pause wp WHERE wp.scope = 'host' AND wp.lifted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM work_pause wp WHERE wp.scope = 'card' AND wp.key = p.card_id AND wp.lifted_at IS NULL) ORDER BY w.requested_at ASC, w.id ASC LIMIT 1",
      )
      .all(),
  );
  if (row === null) {
    return null;
  }
  return workFromRow(row);
}

function readRunByToken(db: DatabaseSync, token: string): WorkRun | null {
  const row = firstRow(db.prepare(`SELECT ${RUN_COLUMNS} FROM plan_run WHERE token_hash = ?`).all(hashRunToken(token)));
  if (row === null) {
    return null;
  }
  return runFromRow(row);
}

function activeRunCount(db: DatabaseSync): number {
  const row = firstRow(db.prepare("SELECT COUNT(*) AS n FROM plan_run WHERE status IN ('starting','running')").all());
  if (row === null) {
    return ZERO;
  }
  return intCol(row, "n");
}

function activeRuns(db: DatabaseSync): readonly WorkRun[] {
  return rowsOf(
    db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM plan_run WHERE status IN ('starting','running') ORDER BY started_at ASC, id ASC`,
      )
      .all(),
  ).map((row) => runFromRow(row));
}

function endedRunsToAnnounce(db: DatabaseSync): readonly WorkRun[] {
  return rowsOf(
    db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM plan_run WHERE status IN ('finished','failed') AND trigger_emitted_at IS NULL ORDER BY ended_at ASC, id ASC`,
      )
      .all(),
  ).map((row) => runFromRow(row));
}

function recordRunHandle(db: DatabaseSync, runId: RunId, handle: string): boolean {
  const written = db
    .prepare("UPDATE plan_run SET handle = ? WHERE id = ? AND handle IS NULL AND status IN ('starting','running')")
    .run(handle, runId);
  return written.changes === ONE_ROW;
}

function listWork(db: DatabaseSync, planId: PlanId): readonly WorkRequest[] {
  return rowsOf(
    db.prepare(`SELECT ${WORK_COLUMNS} FROM plan_work WHERE plan_id = ? ORDER BY requested_at ASC, id ASC`).all(planId),
  ).map((row) => workFromRow(row));
}

function listRuns(db: DatabaseSync, planId: PlanId): readonly WorkRun[] {
  return rowsOf(
    db.prepare(`SELECT ${RUN_COLUMNS} FROM plan_run WHERE plan_id = ? ORDER BY started_at ASC, id ASC`).all(planId),
  ).map((row) => runFromRow(row));
}

export {
  ONE_ROW,
  WORK_COLUMNS,
  activeRunCount,
  activeRuns,
  endedRunsToAnnounce,
  hashRunToken,
  listRuns,
  listWork,
  readMatchedWork,
  readNextWork,
  readOpenWork,
  readRequestedWork,
  readRunById,
  readRunByToken,
  readWorkById,
  recordRunHandle,
};
