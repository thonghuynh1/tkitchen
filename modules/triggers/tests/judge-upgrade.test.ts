import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { KitchenStore } from "../adapters.ts";

const V1_DDL = [
  "CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL)",
  "CREATE TABLE disposition (event_id TEXT NOT NULL REFERENCES event(id), thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer))",
  "CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch))",
  "CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, base_oid TEXT, behind_by INTEGER, status TEXT NOT NULL CHECK (status IN ('up_to_date','behind','needs_base','ambiguous')), since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch))",
  "CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT)",
];

function insertRow(db: DatabaseSync, key: string, seq: number, source: string, meta: string): void {
  db.prepare(
    "INSERT INTO event (id, seq, source, threads, actor, human, addressed, at, text, channel, url, machine, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(key, seq, source, "[]", "alice", 1, null, "2026-01-01T00:00:00.000Z", null, null, null, "m", meta);
}

function makeV1(path: string): void {
  const db = new DatabaseSync(path);
  for (const stmt of V1_DDL) db.exec(stmt);
  db.exec("PRAGMA user_version = 1");
  insertRow(db, "git-1", 1, "git", JSON.stringify({ base: "C", oldHead: "0".repeat(40), newHead: "a".repeat(40) }));
  insertRow(db, "git-2", 2, "git", JSON.stringify({ base: "C", oldHead: "a".repeat(40), newHead: "b".repeat(40) }));
  insertRow(db, "board-1", 3, "board", JSON.stringify({ cardId: "card-1", entryId: "entry-1", seq: 1 }));
  db.prepare(
    "INSERT INTO disposition (event_id, thread, consumer, filtered, outcome, outcome_event_id, rule_id, policy_version, handbacks, at, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "git-1",
    "git:x:B",
    "notice",
    0,
    "behind",
    null,
    "notice.base-moved",
    1,
    "[]",
    "2026-01-01T00:00:00.000Z",
    JSON.stringify({ behindBy: 2 }),
  );
  db.close();
}

describe("judge store upgrade", () => {
  it("upgrades a v1 kitchen.db with events and dispositions", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tk-judge-up-")), "kitchen.db");
    makeV1(path);
    const store = new KitchenStore(path);
    expect(store.userVersion()).toBe(2);
    expect(store.tableNames()).toEqual(expect.arrayContaining(["judge_hold", "judge_session", "ping_answer"]));
    expect(store.countRows("event")).toBe(3);
    expect(store.listDispositions()).toHaveLength(1);
    expect(store.listTriggers()).toHaveLength(3);
    store.close();
    const again = new KitchenStore(path);
    expect(again.userVersion()).toBe(2);
    expect(again.countRows("event")).toBe(3);
    expect(again.listDispositions()).toHaveLength(1);
    again.close();
  });

  it("two processes open a v1 file at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tk-judge-up2-"));
    const path = join(dir, "kitchen.db");
    makeV1(path);
    const script = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "judge-upgrade-worker.mjs");
    const runOpener = (name: string): Promise<void> =>
      new Promise((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [script, path, dir, name], { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.once("error", rejectRun);
        child.once("exit", (code) => {
          if (code === 0) resolveRun();
          else rejectRun(new Error("opener " + name + " exited " + String(code) + ": " + stderr));
        });
      });
    const openers = Promise.all([runOpener("a"), runOpener("b")]);
    const ready = (name: string): boolean => existsSync(join(dir, "ready-" + name));
    const deadline = Date.now() + 15000;
    while (!ready("a") || !ready("b")) {
      if (Date.now() > deadline) throw new Error("openers did not reach the start barrier");
      await new Promise<void>((resolveWait) => {
        setTimeout(resolveWait, 5);
      });
    }
    writeFileSync(join(dir, "go"), "1");
    await openers;
    const store = new KitchenStore(path);
    expect(store.userVersion()).toBe(2);
    expect(store.tableNames().filter((t) => t === "judge_session")).toHaveLength(1);
    expect(store.tableNames()).toEqual(expect.arrayContaining(["judge_hold", "judge_session", "ping_answer"]));
    expect(store.countRows("event")).toBe(3);
    store.close();
  }, 30000);
});
