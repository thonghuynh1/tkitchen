import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

type KitchenDb = DatabaseSync;

const KITCHEN_SCHEMA_VERSION = 3;
const BASE_VERSION = 1;
const JUDGE_VERSION = 2;

const BASE_DDL = [
  "CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL)",
  "CREATE TABLE disposition (event_id TEXT NOT NULL REFERENCES event(id), thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer))",
  "CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch))",
  "CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, base_oid TEXT, behind_by INTEGER, status TEXT NOT NULL CHECK (status IN ('up_to_date','behind','needs_base','ambiguous')), since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch))",
  "CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT)",
];

const JUDGE_DDL = [
  "CREATE TABLE judge_hold (card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)",
  "CREATE TABLE judge_session (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','applied','failed')), moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT CHECK (post_result IN ('posted','suppressed')), posted_at TEXT)",
  "CREATE TABLE ping_answer (trigger_id TEXT PRIMARY KEY REFERENCES event(id), card_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('judging','judged','not_answered')), session_id TEXT, reason TEXT)",
];

const SUMMARY_DDL = [
  "ALTER TABLE judge_session ADD COLUMN summary TEXT",
  "ALTER TABLE judge_session ADD COLUMN summary_upto_seq INTEGER",
  "ALTER TABLE judge_session ADD COLUMN plan_id TEXT",
  "CREATE TABLE judge_summary (card_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, text TEXT NOT NULL, session_key TEXT NOT NULL, at TEXT NOT NULL)",
];

interface UpgradeStep {
  readonly statements: readonly string[];
  readonly version: number;
}

const STEPS: readonly UpgradeStep[] = [
  { statements: BASE_DDL, version: BASE_VERSION },
  { statements: JUDGE_DDL, version: JUDGE_VERSION },
  { statements: SUMMARY_DDL, version: KITCHEN_SCHEMA_VERSION },
];

function openKitchenDb(dbPath: string): KitchenDb {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  return new DatabaseSync(dbPath);
}

function upgradeKitchen(db: KitchenDb, from: number): void {
  for (const step of STEPS) {
    if (from < step.version) {
      for (const statement of step.statements) {
        db.exec(statement);
      }
    }
  }
  db.exec(`PRAGMA user_version = ${String(KITCHEN_SCHEMA_VERSION)}`);
}

export { KITCHEN_SCHEMA_VERSION, openKitchenDb, upgradeKitchen };
export type { KitchenDb };
