import type {
  ClaimWorkInput,
  ClaimWorkOutcome,
  EnqueueWorkInput,
  EnqueueWorkOutcome,
  FinishRunInput,
  RunAuthOutcome,
  RunOutcome,
  RunStatus,
  RunTokenInput,
  StartRunInput,
  WorkRequest,
  WorkRun,
} from "../work-contract.ts";
import {
  ONE_ROW,
  WORK_COLUMNS,
  activeRunCount,
  activeRuns,
  hashRunToken,
  readMatchedWork,
  readNextWork,
  readOpenWork,
  readRequestedWork,
  readRunById,
  readRunByToken,
  readWorkById,
} from "./plan-work-rows.ts";
import type { PlanId, RunId } from "../ids.ts";
import type { DatabaseSync } from "node:sqlite";

function isResumeRefused(input: EnqueueWorkInput): boolean {
  return input.resumeFrom !== null && (input.role === "verifier" || input.role === "reviewer");
}

function insertWork(db: DatabaseSync, input: EnqueueWorkInput): boolean {
  const written = db
    .prepare(`INSERT OR IGNORE INTO plan_work (${WORK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?)`)
    .run(
      input.id,
      input.planId,
      input.role,
      input.stepKey,
      input.rev,
      input.executor,
      input.resumeFrom,
      input.brief,
      input.requestedBy,
      input.at,
    );
  return written.changes === ONE_ROW;
}

function queuedWork(db: DatabaseSync, input: EnqueueWorkInput): WorkRequest {
  const work = readWorkById(db, input.id);
  if (work === null) {
    throw new Error("queued plan work row is missing");
  }
  return work;
}

function existingWork(db: DatabaseSync, input: EnqueueWorkInput): WorkRequest | null {
  const open = readOpenWork(db, input);
  if (open !== null) {
    return open;
  }
  return readWorkById(db, input.id);
}

function insertOrExisting(db: DatabaseSync, input: EnqueueWorkInput): EnqueueWorkOutcome {
  if (insertWork(db, input)) {
    return { kind: "queued", work: queuedWork(db, input) };
  }
  const existing = existingWork(db, input);
  if (existing !== null) {
    return { kind: "existing", work: existing };
  }
  return { kind: "refused", reason: "plan work could not be queued" };
}

function rememberMatch(db: DatabaseSync, input: EnqueueWorkInput, outcome: EnqueueWorkOutcome): void {
  if (outcome.kind === "existing" && outcome.work.id !== input.id) {
    db.prepare("UPDATE plan_work SET matched_requests = json_insert(matched_requests, '$[#]', ?) WHERE id = ?").run(
      input.id,
      outcome.work.id,
    );
  }
}

function enqueueWork(db: DatabaseSync, input: EnqueueWorkInput): EnqueueWorkOutcome {
  if (isResumeRefused(input)) {
    return { kind: "refused", reason: "resume_from is not allowed for verifier or reviewer work" };
  }
  const replayed = readRequestedWork(db, input) ?? readMatchedWork(db, input.id);
  if (replayed !== null) {
    return { kind: "existing", work: replayed };
  }
  const outcome = insertOrExisting(db, input);
  rememberMatch(db, input, outcome);
  return outcome;
}

function claimWorkRow(db: DatabaseSync, work: WorkRequest): boolean {
  const claimed = db
    .prepare("UPDATE plan_work SET status = 'starting' WHERE id = ? AND status = 'requested'")
    .run(work.id);
  return claimed.changes === ONE_ROW;
}

function insertClaimedRun(db: DatabaseSync, input: ClaimWorkInput, work: WorkRequest): void {
  db.prepare(
    "INSERT INTO plan_run (id, work_id, plan_id, role, step_key, token_hash, handle, status, outcome, concern, session_file, questions_at_start, started_at, ended_at, trigger_emitted_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'starting', NULL, NULL, NULL, COALESCE((SELECT MAX(number) FROM plan_question WHERE plan_id = ?), 0), ?, NULL, NULL)",
  ).run(input.runId, work.id, work.planId, work.role, work.stepKey, hashRunToken(input.token), work.planId, input.at);
}

function claimedOutcome(db: DatabaseSync, input: ClaimWorkInput, next: WorkRequest): ClaimWorkOutcome {
  const work = readWorkById(db, next.id);
  const run = readRunById(db, input.runId);
  if (work === null || run === null) {
    throw new Error("claimed plan work row is missing");
  }
  return { kind: "claimed", run, work };
}

function claimNextWork(db: DatabaseSync, input: ClaimWorkInput): ClaimWorkOutcome {
  if (activeRunCount(db) >= input.maxRuns) {
    return { kind: "full" };
  }
  const next = readNextWork(db);
  if (next === null) {
    return { kind: "none" };
  }
  if (!claimWorkRow(db, next)) {
    return { kind: "none" };
  }
  insertClaimedRun(db, input, next);
  return claimedOutcome(db, input, next);
}

function startRun(db: DatabaseSync, runId: RunId, input: StartRunInput): boolean {
  const written = db
    .prepare(
      "UPDATE plan_run SET status = 'running', handle = COALESCE(?, handle), session_file = COALESCE(?, session_file) WHERE id = ? AND status = 'starting'",
    )
    .run(input.handle, input.sessionFile, runId);
  if (written.changes !== ONE_ROW) {
    return false;
  }
  const run = readRunById(db, runId);
  if (run === null) {
    return false;
  }
  db.prepare("UPDATE plan_work SET status = 'running' WHERE id = ? AND status = 'starting'").run(run.workId);
  return true;
}

function releaseSessionHold(db: DatabaseSync, planId: PlanId, session: string): void {
  db.prepare(
    "UPDATE plan_step_run SET session = NULL, status = CASE WHEN status = 'in_progress' THEN 'pending' ELSE status END, version = version + 1 WHERE plan_id = ? AND session = ?",
  ).run(planId, session);
  db.prepare(
    "UPDATE plan_step_run SET review_session = NULL, status = CASE WHEN status = 'in_review' THEN 'ready_for_review' ELSE status END, version = version + 1 WHERE plan_id = ? AND review_session = ?",
  ).run(planId, session);
}

function releaseHolds(db: DatabaseSync, run: WorkRun): void {
  releaseSessionHold(db, run.planId, run.id);
  if (run.sessionFile !== null) {
    releaseSessionHold(db, run.planId, run.sessionFile);
  }
}

function releaseFinishHolds(db: DatabaseSync, before: WorkRun, sessionFile: string | null): void {
  releaseHolds(db, before);
  if (sessionFile !== before.sessionFile && sessionFile !== null) {
    releaseSessionHold(db, before.planId, sessionFile);
  }
}

function isActiveRun(run: WorkRun): boolean {
  return run.status === "starting" || run.status === "running";
}

function terminalStatus(outcome: RunOutcome): RunStatus {
  if (outcome === "failed") {
    return "failed";
  }
  return "finished";
}

function finishSessionFile(input: FinishRunInput, before: WorkRun): string | null {
  if (typeof input.sessionFile === "string") {
    return input.sessionFile;
  }
  if ("sessionFile" in input) {
    return null;
  }
  return before.sessionFile;
}

function writeFinishedRun(db: DatabaseSync, input: FinishRunInput, sessionFile: string | null): RunStatus | null {
  const terminal = terminalStatus(input.outcome);
  const written = db
    .prepare(
      "UPDATE plan_run SET status = ?, outcome = ?, concern = ?, ended_at = ?, session_file = ?, questions_at_end = COALESCE((SELECT MAX(number) FROM plan_question WHERE plan_id = plan_run.plan_id), 0) WHERE id = ? AND status IN ('starting','running')",
    )
    .run(terminal, input.outcome, input.concern, input.at, sessionFile, input.runId);
  if (written.changes !== ONE_ROW) {
    return null;
  }
  return terminal;
}

function finishRun(db: DatabaseSync, input: FinishRunInput): boolean {
  const before = readRunById(db, input.runId);
  if (before === null || !isActiveRun(before)) {
    return false;
  }
  const sessionFile = finishSessionFile(input, before);
  const terminal = writeFinishedRun(db, input, sessionFile);
  if (terminal === null) {
    return false;
  }
  db.prepare("UPDATE plan_work SET status = ? WHERE id = ?").run(terminal, before.workId);
  releaseFinishHolds(db, before, sessionFile);
  return true;
}

function failOneRun(db: DatabaseSync, run: WorkRun, at: string): WorkRun | null {
  const written = db
    .prepare(
      "UPDATE plan_run SET status = 'failed', outcome = 'failed', ended_at = ? WHERE id = ? AND status IN ('starting','running')",
    )
    .run(at, run.id);
  if (written.changes !== ONE_ROW) {
    return null;
  }
  db.prepare("UPDATE plan_work SET status = 'failed' WHERE id = ?").run(run.workId);
  releaseHolds(db, run);
  return readRunById(db, run.id);
}

function failOrphanedRuns(db: DatabaseSync, at: string): readonly WorkRun[] {
  const failed: WorkRun[] = [];
  for (const run of activeRuns(db)) {
    const ended = failOneRun(db, run, at);
    if (ended !== null) {
      failed.push(ended);
    }
  }
  return failed;
}

function roleForbidden(run: WorkRun, input: RunTokenInput): boolean {
  if (typeof input.role !== "string") {
    return false;
  }
  return input.role !== run.role;
}

function stepForbidden(run: WorkRun, input: RunTokenInput): boolean {
  if (typeof input.stepKey !== "string") {
    return false;
  }
  return run.stepKey !== input.stepKey;
}

function isForbidden(run: WorkRun, input: RunTokenInput): boolean {
  if (run.planId !== input.planId) {
    return true;
  }
  if (roleForbidden(run, input)) {
    return true;
  }
  return stepForbidden(run, input);
}

function authenticateRunToken(db: DatabaseSync, input: RunTokenInput): RunAuthOutcome {
  const run = readRunByToken(db, input.token);
  if (run === null || !isActiveRun(run)) {
    return { kind: "unauthorized" };
  }
  if (isForbidden(run, input)) {
    return { kind: "forbidden" };
  }
  return { kind: "ok", run };
}

function markTriggerEmitted(db: DatabaseSync, runId: RunId, at: string): boolean {
  const written = db
    .prepare("UPDATE plan_run SET trigger_emitted_at = ? WHERE id = ? AND trigger_emitted_at IS NULL")
    .run(at, runId);
  return written.changes === ONE_ROW;
}
export { authenticateRunToken, claimNextWork, enqueueWork, failOrphanedRuns, finishRun, markTriggerEmitted, startRun };
export { activeRuns, endedRunsToAnnounce, listRuns, listWork, recordRunHandle } from "./plan-work-rows.ts";
export { lastFinishedPlannerSession, readRunSession, storeRunSession } from "./stored-sessions.ts";
export { consecutiveCardFailures, finishRunAndPause, liftPauses, listActivePauses } from "./work-pause.ts";
