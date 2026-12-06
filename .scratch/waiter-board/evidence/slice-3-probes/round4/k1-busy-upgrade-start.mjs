// K1: a plain `tkitchen board` (no IPC) on a v1 kitchen.db that another process writes for ~3 s must still start.
// Run from the worktree root: node <this file>
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const home = mkdtempSync(join(tmpdir(), "k1-board-"));
const db = new DatabaseSync(join(home, "kitchen.db"));
db.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL);
CREATE TABLE disposition (event_id TEXT NOT NULL REFERENCES event(id), thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer));
CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch));
CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, behind_by INTEGER, status TEXT NOT NULL CHECK (status IN ('up_to_date','behind','needs_base','ambiguous')), since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch));
CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT);
PRAGMA user_version = 1;`);
db.close();
const env = { ...process.env, TKITCHEN_HOME: home, TKITCHEN_GITHUB_CLIENT_ID: "", TKITCHEN_GITHUB_CLIENT_SECRET: "", TKITCHEN_BOARD_PUBLIC_URL: "", TKITCHEN_JUDGE_MODEL: "" };
const writer = new DatabaseSync(join(home, "kitchen.db"));
writer.exec("BEGIN IMMEDIATE");
const t0 = Date.now();
const board = spawn(process.execPath, ["--experimental-strip-types", "modules/cli/lib/adapters/main.ts", "board", "--host", "127.0.0.1", "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; board.stdout.on("data", (c) => { out += c; }); board.stderr.on("data", (c) => { out += c; });
let exit = null; board.on("exit", (code, signal) => { exit = { code, signal, ms: Date.now() - t0 }; });
setTimeout(() => { writer.exec("ROLLBACK"); writer.close(); }, 3000);
setTimeout(() => {
  const check = new DatabaseSync(join(home, "kitchen.db"));
  const version = check.prepare("PRAGMA user_version").get().user_version; check.close();
  const result = { exit, upgradedTo: version, boardUrlPrinted: /board at /.test(out), lockExists: existsSync(join(home, "board.lock")), output: out.trim().slice(0, 400) };
  console.log(JSON.stringify(result, null, 1));
  if (!exit) board.kill();
  const ok = exit === null && result.boardUrlPrinted && version === 2;
  console.log(ok ? "K1 PASS" : "K1 FAIL: board must still be running, print its URL and upgrade kitchen.db after the writer releases");
  process.exitCode = ok ? 0 : 1;
}, 9000);
