import type { PlanId, RunId } from "../ids.ts";
import type { StoreSessionInput, StoredSessionFacts } from "../work-contract.ts";
import { firstRow, nullableIntCol, nullableTextCol, textCol } from "./plan-store-columns.ts";
import type { DatabaseSync } from "node:sqlite";
import { isRunId } from "../ids.ts";

const ONE_ROW = 1;

function storeRunSession(db: DatabaseSync, input: StoreSessionInput): boolean {
  const updated = db
    .prepare(
      "UPDATE plan_run SET session_id = ?, executor = ?, model = ?, context_tokens = ? WHERE id = ? AND status IN ('starting','running')",
    )
    .run(input.sessionKey, input.executor, input.model, input.contextTokens, input.runId);
  if (updated.changes !== ONE_ROW) {
    return false;
  }
  const bytes = new Uint8Array(input.raw.buffer, input.raw.byteOffset, input.raw.byteLength);
  db.prepare("INSERT OR REPLACE INTO plan_run_session (run_id, raw) VALUES (?, ?)").run(input.runId, bytes);
  return true;
}

function readRunSession(db: DatabaseSync, runId: RunId): Uint8Array | null {
  const row = firstRow(db.prepare("SELECT raw FROM plan_run_session WHERE run_id = ?").all(runId));
  if (row === null) {
    return null;
  }
  const { raw } = row;
  if (!(raw instanceof Uint8Array)) {
    return null;
  }
  return new Uint8Array(raw);
}

function lastFinishedPlannerSession(db: DatabaseSync, planId: PlanId): StoredSessionFacts | null {
  const row = firstRow(
    db
      .prepare(
        "SELECT r.id, r.session_id, r.executor, r.model, r.context_tokens, s.run_id AS stored_run_id FROM plan_run r LEFT JOIN plan_run_session s ON s.run_id = r.id WHERE r.plan_id = ? AND r.role = 'planner' AND r.status = 'finished' ORDER BY r.ended_at DESC, r.rowid DESC LIMIT 1",
      )
      .all(planId),
  );
  if (row === null || nullableTextCol(row, "stored_run_id") === null) {
    return null;
  }
  const runId = textCol(row, "id");
  if (!isRunId(runId)) {
    throw new Error("stored plan run id is malformed");
  }
  return {
    contextTokens: nullableIntCol(row, "context_tokens"),
    executor: nullableTextCol(row, "executor"),
    model: nullableTextCol(row, "model"),
    runId,
    sessionKey: nullableTextCol(row, "session_id"),
  };
}

export { lastFinishedPlannerSession, readRunSession, storeRunSession };
