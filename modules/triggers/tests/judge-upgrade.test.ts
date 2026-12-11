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

const V2_DDL = [
  "CREATE TABLE judge_hold (card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)",
  "CREATE TABLE judge_session (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','applied','failed')), moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT CHECK (post_result IN ('posted','suppressed')), posted_at TEXT)",
  "CREATE TABLE ping_answer (trigger_id TEXT PRIMARY KEY REFERENCES event(id), card_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('judging','judged','not_answered')), session_id TEXT, reason TEXT)",
];
const V3_VERSION = 3;
const SUMMARY_SEQ = 4;

function makeV2(filePath: string): void {
  makeV1(filePath);
  const db = new DatabaseSync(filePath);
  for (const stmt of V2_DDL) {
    db.exec(stmt);
  }
  db.exec("PRAGMA user_version = 2");
  db.prepare(
    "INSERT INTO judge_session (id, card_id, status, moves, failure, session_file, tokens, started_at, deadline_at, ended_at, post_result, posted_at) VALUES (?, ?, 'applied', ?, NULL, NULL, 10, ?, ?, ?, 'posted', ?)",
  ).run(
    "s-old",
    "card-1",
    "[]",
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:03:00.000Z",
    "2026-01-01T00:00:10.000Z",
    "2026-01-01T00:00:11.000Z",
  );
  db.close();
}

function sessionColumns(filePath: string): unknown[] {
  const raw = new DatabaseSync(filePath);
  const columns = raw
    .prepare("PRAGMA table_info(judge_session)")
    .all()
    .map((col: Readonly<Record<string, unknown>>) => col["name"]);
  raw.close();
  return columns;
}

interface V2UpgradeSnapshot {
  readonly columns: readonly unknown[];
  readonly reopenVersion: number;
  readonly summary: ReturnType<KitchenStore["lastSummary"]>;
  readonly tables: readonly string[];
  readonly triggerCount: number;
  readonly version: number;
}

function verifyV2Upgrade(filePath: string): V2UpgradeSnapshot {
  const store = new KitchenStore(filePath);
  const version = store.userVersion();
  const tables = store.tableNames();
  store.saveSummary({
    at: "2026-01-01T00:01:00.000Z",
    cardKey: "card-1",
    sessionKey: "s-old",
    summary: { text: "decided on v3", uptoSeq: SUMMARY_SEQ },
  });
  store.close();
  const again = new KitchenStore(filePath);
  const snapshot: V2UpgradeSnapshot = {
    columns: sessionColumns(filePath),
    reopenVersion: again.userVersion(),
    summary: again.lastSummary("card-1"),
    tables,
    triggerCount: again.countRows("event"),
    version,
  };
  again.close();
  return snapshot;
}

describe("judge store upgrade", () => {
  it("upgrades a v1 kitchen.db with events and dispositions", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tk-judge-up-")), "kitchen.db");
    makeV1(path);
    const store = new KitchenStore(path);
    expect(store.userVersion()).toBe(V3_VERSION);
    expect(store.tableNames()).toEqual(
      expect.arrayContaining(["judge_hold", "judge_session", "judge_summary", "ping_answer"]),
    );
    expect(store.countRows("event")).toBe(V3_VERSION);
    expect(store.listDispositions()).toHaveLength(1);
    expect(store.listTriggers()).toHaveLength(V3_VERSION);
    store.close();
    const again = new KitchenStore(path);
    expect(again.userVersion()).toBe(V3_VERSION);
    expect(again.countRows("event")).toBe(V3_VERSION);
    expect(again.listDispositions()).toHaveLength(1);
    again.close();
  });

  it("v2 → v3 adds the judge_session columns and judge_summary; reopen is a no-op", { timeout: 10_000 }, () => {
    expect.hasAssertions();
    const path = join(tmpdir(), `tk-judge-up-v2-${String(process.pid)}.db`);
    makeV2(path);
    const snap = verifyV2Upgrade(path);
    expect(snap.version).toBe(V3_VERSION);
    expect(snap.reopenVersion).toBe(V3_VERSION);
    expect(snap.tables).toContain("judge_summary");
    expect(["summary", "summary_upto_seq", "plan_id"].every((col) => snap.columns.includes(col))).toBe(true);
    expect(snap.summary).toStrictEqual({ text: "decided on v3", uptoSeq: SUMMARY_SEQ });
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
    expect(store.userVersion()).toBe(3);
    expect(store.tableNames().filter((t) => t === "judge_session")).toHaveLength(1);
    expect(store.tableNames()).toEqual(
      expect.arrayContaining(["judge_hold", "judge_session", "judge_summary", "ping_answer"]),
    );
    expect(store.countRows("event")).toBe(3);
    store.close();
  }, 30000);
});
