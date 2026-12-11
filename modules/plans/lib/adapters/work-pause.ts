import type {
  FinishRunAndPauseInput,
  FinishRunInput,
  WorkPause,
  WorkPauseInput,
  WorkPauseScope,
} from "../work-contract.ts";
import { firstRow, nullableTextCol, rowsOf, textCol } from "./plan-store-columns.ts";
import type { CardId } from "../../../cards/index.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Row } from "./plan-store-columns.ts";

const ZERO = 0;
const ONE = 1;
const PAUSE_COLUMNS = "scope, key, reason, at, lifted_at";

function isPauseScope(value: string): value is WorkPauseScope {
  return value === "host" || value === "card";
}

function pauseFromRow(row: Row): WorkPause {
  const scope = textCol(row, "scope");
  if (!isPauseScope(scope)) {
    throw new Error("stored work pause row is malformed");
  }
  return {
    at: textCol(row, "at"),
    key: textCol(row, "key"),
    liftedAt: nullableTextCol(row, "lifted_at"),
    reason: textCol(row, "reason"),
    scope,
  };
}

function hasActivePauseKey(db: DatabaseSync, scope: WorkPauseScope, key: string): boolean {
  const row = firstRow(
    db
      .prepare("SELECT 1 AS present FROM work_pause WHERE scope = ? AND key = ? AND lifted_at IS NULL LIMIT 1")
      .all(scope, key),
  );
  return row !== null;
}

function recordPause(db: DatabaseSync, input: WorkPauseInput, at: string): void {
  if (hasActivePauseKey(db, input.scope, input.key)) {
    return;
  }
  db.prepare(
    "INSERT INTO work_pause (scope, key, reason, at, lifted_at) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(scope, key, at) DO UPDATE SET reason = excluded.reason, lifted_at = NULL",
  ).run(input.scope, input.key, input.reason, at);
}

function listActivePauses(db: DatabaseSync, cardId?: CardId): readonly WorkPause[] {
  if (typeof cardId === "string") {
    return rowsOf(
      db
        .prepare(
          `SELECT ${PAUSE_COLUMNS} FROM work_pause WHERE lifted_at IS NULL AND (scope = 'host' OR (scope = 'card' AND key = ?)) ORDER BY at ASC, scope ASC, key ASC`,
        )
        .all(cardId),
    ).map((row) => pauseFromRow(row));
  }
  return rowsOf(
    db
      .prepare(`SELECT ${PAUSE_COLUMNS} FROM work_pause WHERE lifted_at IS NULL ORDER BY at ASC, scope ASC, key ASC`)
      .all(),
  ).map((row) => pauseFromRow(row));
}

interface LiftPausesRequest {
  readonly at: string;
  readonly cardId: CardId;
  readonly liftKey?: string | undefined;
}

function recordLiftKey(db: DatabaseSync, request: LiftPausesRequest & { readonly liftKey: string }): boolean {
  const written = db
    .prepare("INSERT OR IGNORE INTO work_pause_lift (lift_key, card_id, at) VALUES (?, ?, ?)")
    .run(request.liftKey, request.cardId, request.at);
  return Number(written.changes) > ZERO;
}

function liftPauses(db: DatabaseSync, request: LiftPausesRequest): boolean {
  if (typeof request.liftKey === "string" && !recordLiftKey(db, { ...request, liftKey: request.liftKey })) {
    return false;
  }
  const written = db
    .prepare(
      "UPDATE work_pause SET lifted_at = ? WHERE lifted_at IS NULL AND (scope = 'host' OR (scope = 'card' AND key = ?))",
    )
    .run(request.at, request.cardId);
  return Number(written.changes) > ZERO;
}

function latestLiftAt(db: DatabaseSync, cardId: CardId): string | null {
  const row = firstRow(
    db
      .prepare(
        "SELECT MAX(lifted_at) AS latest FROM work_pause WHERE lifted_at IS NOT NULL AND (scope = 'host' OR (scope = 'card' AND key = ?))",
      )
      .all(cardId),
  );
  if (row === null) {
    return null;
  }
  return nullableTextCol(row, "latest");
}

function endedCardRunOutcomes(db: DatabaseSync, cardId: CardId, afterAt: string | null): readonly Row[] {
  if (afterAt === null) {
    return rowsOf(
      db
        .prepare(
          "SELECT r.outcome FROM plan_run r JOIN plan p ON p.id = r.plan_id WHERE p.card_id = ? AND r.ended_at IS NOT NULL ORDER BY r.ended_at DESC, r.rowid DESC",
        )
        .all(cardId),
    );
  }
  return rowsOf(
    db
      .prepare(
        "SELECT r.outcome FROM plan_run r JOIN plan p ON p.id = r.plan_id WHERE p.card_id = ? AND r.ended_at IS NOT NULL AND r.ended_at > ? ORDER BY r.ended_at DESC, r.rowid DESC",
      )
      .all(cardId, afterAt),
  );
}

function consecutiveCardFailures(db: DatabaseSync, cardId: CardId): number {
  const afterAt = latestLiftAt(db, cardId);
  const rows = endedCardRunOutcomes(db, cardId, afterAt);
  let failures = ZERO;
  for (const row of rows) {
    if (nullableTextCol(row, "outcome") === "failed") {
      failures += ONE;
    } else {
      break;
    }
  }
  return failures;
}

function finishRunAndPause(
  db: DatabaseSync,
  input: FinishRunAndPauseInput,
  finish: (database: DatabaseSync, runInput: FinishRunInput) => boolean,
): boolean {
  if (!finish(db, input)) {
    return false;
  }
  if (input.pause !== null) {
    recordPause(db, input.pause, input.at);
  }
  return true;
}

export { consecutiveCardFailures, finishRunAndPause, liftPauses, listActivePauses };
