import type { PlanId } from "../../modules/plans/index.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";

const { existsSync: exists, mkdtempSync: makeTemp, rmSync: remove } = process.getBuiltinModule("node:fs");
const { tmpdir } = process.getBuiltinModule("node:os");
const paths = process.getBuiltinModule("node:path");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const CLEANUP_RETRIES = 10;
const CLEANUP_DELAY_MS = 100;
const TABLES = [
  "plan",
  "plan_revision",
  "plan_step",
  "plan_step_run",
  "plan_question",
  "plan_validation",
  "plan_decision",
  "plan_work",
] as const;

let simRoot: string | null = null;

class SimStore extends SqlitePlanStore {
  public setBusyTimeout(ms: number): void {
    this.db.exec(`PRAGMA busy_timeout = ${String(ms)}`);
  }
}

function plansSimRoot(): string {
  simRoot ??= makeTemp(paths.join(tmpdir(), "tkitchen-plans-sim-"));
  return simRoot;
}

function seedDirectory(seed: number): { readonly dir: string; readonly dbPath: string } {
  const dir = makeTemp(paths.join(plansSimRoot(), `seed-${String(seed)}-`));
  return { dbPath: paths.join(dir, "kitchen.db"), dir };
}

function removeFailure(path: string): string | null {
  try {
    remove(path, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true, retryDelay: CLEANUP_DELAY_MS });
  } catch (error) {
    return String(error);
  }
  return null;
}

function tryRemove(path: string): boolean {
  return removeFailure(path) === null;
}

function plansSimRootEmpty(): boolean {
  if (simRoot === null || !exists(simRoot)) {
    return true;
  }
  if (!tryRemove(simRoot)) {
    return false;
  }
  simRoot = null;
  return true;
}

type Reader = InstanceType<typeof DatabaseSync>;
type Prepared = ReturnType<Reader["prepare"]>;

const STATEMENT_CACHE = new WeakMap<Reader, Map<string, Prepared>>();

function cachedStatement(reader: Reader, sql: string): Prepared {
  let cache = STATEMENT_CACHE.get(reader);
  if (!cache) {
    cache = new Map();
    STATEMENT_CACHE.set(reader, cache);
  }
  const existing = cache.get(sql);
  if (existing) {
    return existing;
  }
  const statement = reader.prepare(sql);
  cache.set(sql, statement);
  return statement;
}

function snapshot(reader: Reader): string {
  const parts: string[] = [];
  for (const table of TABLES) {
    const rows = cachedStatement(reader, `SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  return parts.join("\n");
}

function runsSnapshot(reader: Reader): string {
  const rows = cachedStatement(reader, "SELECT * FROM plan_step_run ORDER BY plan_id, key").all();
  return JSON.stringify(rows);
}

function forcePlanPendingApproval(dbPath: string, planId: PlanId): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE plan SET status = 'pending_approval' WHERE id = ?").run(planId);
  } finally {
    db.close();
  }
}

export {
  DatabaseSync,
  SimStore,
  cachedStatement,
  forcePlanPendingApproval,
  plansSimRootEmpty,
  removeFailure,
  runsSnapshot,
  seedDirectory,
  snapshot,
  tryRemove,
};
export type { Reader };
