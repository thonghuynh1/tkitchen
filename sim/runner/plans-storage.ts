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

function snapshot(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const parts: string[] = [];
  for (const table of TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  db.close();
  return parts.join("\n");
}

function runsSnapshot(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare("SELECT * FROM plan_step_run ORDER BY plan_id, key").all();
  db.close();
  return JSON.stringify(rows);
}

function snapshots(dbPath: string): { readonly before: string; readonly beforeRuns: string } {
  return { before: snapshot(dbPath), beforeRuns: runsSnapshot(dbPath) };
}

export {
  DatabaseSync,
  SimStore,
  plansSimRootEmpty,
  removeFailure,
  runsSnapshot,
  seedDirectory,
  snapshot,
  snapshots,
  tryRemove,
};
