import { intCol, rowsOf } from "./plan-store-columns.ts";
import type { DatabaseSync } from "node:sqlite";
import { migrateFindingsV2ToV3 } from "./plan-findings.ts";
import { mkdirSync } from "node:fs";
import path from "node:path";

const BUSY_ERRCODE = 5;
const BUSY_WAIT_MS = 25;
const FIRST_ATTEMPT = 1;
const INT32_BYTES = 4;
const PLAN_SCHEMA_VERSION = 5;
const FINDINGS_SCHEMA_VERSION = 3;
const TX_ATTEMPTS = 200;
const ZERO = 0;

const WORK_MATCH_COLUMN = "matched_requests";

const RUN_EXTRA_COLUMNS = [
  ["questions_at_start", "INTEGER NOT NULL DEFAULT 0"],
  ["questions_at_end", "INTEGER"],
  ["session_id", "TEXT"],
  ["executor", "TEXT"],
  ["model", "TEXT"],
  ["context_tokens", "INTEGER"],
] as const;

const DDL = [
  "CREATE TABLE IF NOT EXISTS plan_schema (version INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, repo TEXT, status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','approved','skipped','closed')), current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER, skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT, CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)))",
  "CREATE UNIQUE INDEX IF NOT EXISTS plan_one_open_per_card ON plan(card_id) WHERE status NOT IN ('closed','skipped')",
  "CREATE TABLE IF NOT EXISTS plan_revision (plan_id TEXT NOT NULL REFERENCES plan(id), number INTEGER NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL, written_by_session TEXT, written_by TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE IF NOT EXISTS plan_step (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, repo TEXT, depends_on TEXT NOT NULL, substeps TEXT NOT NULL, PRIMARY KEY (plan_id, rev, key))",
  "CREATE TABLE IF NOT EXISTS plan_step_run (plan_id TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','in_progress','ready_for_review','in_review','changes_requested','awaiting_merge','done','failed')), session TEXT, review_session TEXT, pr_url TEXT, notes TEXT, releases INTEGER NOT NULL DEFAULT 0, verdicts INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (plan_id, key))",
  "CREATE TABLE IF NOT EXISTS plan_question (plan_id TEXT NOT NULL, number INTEGER NOT NULL, text TEXT NOT NULL, options TEXT NOT NULL, recommended TEXT, assumption TEXT, answer TEXT, answered_by TEXT, answered_at TEXT, incorporated_in INTEGER, answered_rev INTEGER, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE IF NOT EXISTS plan_validation (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('ready','not_ready')), concerns TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (plan_id, rev, session))",
  "CREATE TABLE IF NOT EXISTS plan_finding (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, number INTEGER NOT NULL, session TEXT NOT NULL, level TEXT NOT NULL CHECK (level IN ('blocker','warning')), text TEXT NOT NULL, addressed_rev INTEGER, ignored_reason TEXT, PRIMARY KEY (plan_id, rev, number))",
  "CREATE TABLE IF NOT EXISTS plan_decision (plan_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('approve','reject','force_submit','hand_over','skip','close','decide_escalation')), rev INTEGER, by TEXT NOT NULL, reason TEXT, at TEXT NOT NULL, PRIMARY KEY (plan_id, seq))",
  "CREATE TABLE IF NOT EXISTS plan_work (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, role TEXT NOT NULL, step_key TEXT, rev INTEGER NOT NULL, executor TEXT, resume_from TEXT, brief TEXT, requested_by TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, matched_requests TEXT NOT NULL DEFAULT '[]')",
  "CREATE UNIQUE INDEX IF NOT EXISTS plan_work_one_open ON plan_work (plan_id, role, coalesce(step_key, ''), rev) WHERE status IN ('requested','starting','running')",
  "CREATE TABLE IF NOT EXISTS plan_run (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES plan_work(id), plan_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('planner','verifier','implementer','reviewer')), step_key TEXT, token_hash TEXT NOT NULL UNIQUE, handle TEXT, status TEXT NOT NULL CHECK (status IN ('starting','running','finished','failed')), outcome TEXT CHECK (outcome IN ('clean','concern','failed')), concern TEXT, session_file TEXT, questions_at_start INTEGER NOT NULL DEFAULT 0, questions_at_end INTEGER, session_id TEXT, executor TEXT, model TEXT, context_tokens INTEGER, started_at TEXT NOT NULL, ended_at TEXT, trigger_emitted_at TEXT)",
  "CREATE TABLE IF NOT EXISTS plan_run_session (run_id TEXT PRIMARY KEY REFERENCES plan_run(id), raw BLOB NOT NULL)",
  "CREATE INDEX IF NOT EXISTS plan_run_by_work ON plan_run(work_id)",
  "CREATE INDEX IF NOT EXISTS plan_run_by_status ON plan_run(status)",
  "CREATE TABLE IF NOT EXISTS work_pause (scope TEXT NOT NULL CHECK (scope IN ('host','card')), key TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, lifted_at TEXT, PRIMARY KEY (scope, key, at))",
  "CREATE INDEX IF NOT EXISTS work_pause_active ON work_pause(scope, key) WHERE lifted_at IS NULL",
  "CREATE TABLE IF NOT EXISTS work_pause_lift (lift_key TEXT PRIMARY KEY, card_id TEXT NOT NULL, at TEXT NOT NULL)",
];

function ensureDatabaseDirectory(dbPath: string): void {
  mkdirSync(path.dirname(dbPath), { recursive: true });
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return rowsOf(db.prepare(`PRAGMA table_info(${table})`).all()).map((column) => String(column["name"]));
}

function addQuestionColumns(db: DatabaseSync): void {
  const questionColumns = columnNames(db, "plan_question");
  if (!questionColumns.includes("answered_rev")) {
    db.exec("ALTER TABLE plan_question ADD COLUMN answered_rev INTEGER");
    if (questionColumns.includes("replaced_rev")) {
      db.exec("UPDATE plan_question SET answered_rev = replaced_rev WHERE replaced_rev IS NOT NULL");
    }
  }
}

function addWorkColumns(db: DatabaseSync): void {
  if (!columnNames(db, "plan_work").includes(WORK_MATCH_COLUMN)) {
    db.exec(`ALTER TABLE plan_work ADD COLUMN ${WORK_MATCH_COLUMN} TEXT NOT NULL DEFAULT '[]'`);
  }
}

function addRunColumns(db: DatabaseSync): void {
  const runColumns = columnNames(db, "plan_run");
  for (const [name, definition] of RUN_EXTRA_COLUMNS) {
    if (!runColumns.includes(name)) {
      db.exec(`ALTER TABLE plan_run ADD COLUMN ${name} ${definition}`);
    }
  }
}

function addMissingColumns(db: DatabaseSync): void {
  addQuestionColumns(db);
  addWorkColumns(db);
  addRunColumns(db);
}

function currentSchemaVersion(db: DatabaseSync): number | null {
  const rows = rowsOf(db.prepare("SELECT version FROM plan_schema LIMIT 1").all());
  const [first] = rows;
  if (!first) {
    return null;
  }
  return intCol(first, "version");
}

function initSchema(db: DatabaseSync): void {
  for (const stmt of DDL) {
    db.exec(stmt);
  }
  addMissingColumns(db);
  const existingVersion = currentSchemaVersion(db);
  if (existingVersion !== null && existingVersion < FINDINGS_SCHEMA_VERSION) {
    migrateFindingsV2ToV3(db);
  }
  db.prepare("INSERT INTO plan_schema (version) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM plan_schema)").run(
    PLAN_SCHEMA_VERSION,
  );
  db.prepare("UPDATE plan_schema SET version = ? WHERE version < ?").run(PLAN_SCHEMA_VERSION, PLAN_SCHEMA_VERSION);
}

function isBusyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && error.errcode === BUSY_ERRCODE;
}

function waitBriefly(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(INT32_BYTES)), ZERO, ZERO, ms);
}

function retryBusy<Value>(attemptOnce: () => Value): Value {
  for (let attempt = FIRST_ATTEMPT; attempt < TX_ATTEMPTS; attempt += FIRST_ATTEMPT) {
    try {
      return attemptOnce();
    } catch (error) {
      if (!isBusyError(error)) {
        throw error;
      }
      waitBriefly(BUSY_WAIT_MS);
    }
  }
  return attemptOnce();
}

export { ensureDatabaseDirectory, initSchema, retryBusy };
