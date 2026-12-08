import { AT, CARD, FIRST_NUMBER, NONE, PLAN, present } from "./sqlite-plan-store-fixture.ts";
import type { EnqueueWorkInput, RunId, WorkId } from "../index.ts";
import { isRunId, isWorkId } from "../index.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import type { SqlitePlanStore } from "../adapters.ts";
import { plainRow } from "./sqlite-plan-store-sandbox.ts";

const TOKEN = "run-token-0001-secret";
const MAX_THREE = 3;

function workId(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in test");
  }
  return value;
}

function runId(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in test");
  }
  return value;
}

const WORK = workId("work-0001");
const RUN = runId("run-0001");

function workInput(over: Partial<EnqueueWorkInput> = {}): EnqueueWorkInput {
  return {
    at: AT,
    brief: "do the step",
    executor: null,
    id: WORK,
    planId: PLAN,
    requestedBy: "judge-session-1",
    resumeFrom: null,
    rev: FIRST_NUMBER,
    role: "implementer",
    stepKey: "alpha",
    ...over,
  };
}

function claim(store: SqlitePlanStore, run: RunId, token: string): ReturnType<SqlitePlanStore["claimNextWork"]> {
  return store.claimNextWork({ at: AT, maxRuns: MAX_THREE, runId: run, token });
}

function finishClean(store: SqlitePlanStore, run: RunId): boolean {
  return store.finishRun({ at: AT, concern: null, outcome: "clean", runId: run });
}

function seedHold(
  sandbox: Sandbox,
  key: string,
  sessions: { readonly reviewSession: string | null; readonly session: string | null },
): void {
  const db = sandbox.databaseAt();
  try {
    db.prepare(
      "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes) VALUES (?, ?, 'in_progress', ?, ?, NULL, NULL)",
    ).run(PLAN, key, sessions.session, sessions.reviewSession);
  } finally {
    db.close();
  }
}

function holdRows(sandbox: Sandbox): readonly Readonly<Record<string, unknown>>[] {
  return sandbox
    .rows("SELECT key, status, session, review_session, version FROM plan_step_run ORDER BY key")
    .map((row) => plainRow(row));
}

function firstOf<Value>(items: readonly Value[]): Value {
  if (items.length === NONE) {
    throw new Error("expected a first item in test");
  }
  return present(items[NONE] ?? null);
}

function rowByKey(rows: readonly Readonly<Record<string, unknown>>[], key: string): Readonly<Record<string, unknown>> {
  return firstOf(rows.filter((item) => item["key"] === key));
}

function seedV1Database(sandbox: Sandbox): void {
  const db = sandbox.databaseAt();
  try {
    db.exec("CREATE TABLE plan_schema (version INTEGER NOT NULL)");
    db.exec("INSERT INTO plan_schema (version) VALUES (1)");
    db.exec(
      "CREATE TABLE plan (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, repo TEXT, status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','approved','skipped','closed')), current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER, skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT, CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)))",
    );
    db.prepare(
      "INSERT INTO plan (id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at) VALUES (?, ?, NULL, 'draft', 0, NULL, NULL, NULL, NULL, 'github:1', ?, NULL)",
    ).run(PLAN, CARD, AT);
  } finally {
    db.close();
  }
}

function schemaRows(sandbox: Sandbox): readonly Readonly<Record<string, unknown>>[] {
  return sandbox.rows("SELECT version FROM plan_schema").map((row) => plainRow(row));
}

export {
  RUN,
  TOKEN,
  WORK,
  claim,
  finishClean,
  firstOf,
  holdRows,
  rowByKey,
  runId,
  schemaRows,
  seedHold,
  seedV1Database,
  workId,
  workInput,
};
