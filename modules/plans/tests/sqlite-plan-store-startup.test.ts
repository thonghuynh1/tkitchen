import { AT, CARD, FIRST_NUMBER, JUDGE, NONE, OWNER, PLAN, SECOND_NUMBER } from "./sqlite-plan-store-fixture.ts";
import { expect, it } from "vitest";
import type { PlanStoreFaults } from "../index.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import { SqlitePlanStore } from "../adapters.ts";
import { initialPlan } from "./sqlite-plan-store-setup.ts";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

const SQLITE_BUSY = 5;
const HOLD_MS = 800;

class CommitBusyFault {
  public armed = false;
  public thrown = NONE;

  public at(point: Parameters<PlanStoreFaults["at"]>[typeof NONE]): void {
    if (this.armed && point === "after-commit" && this.thrown === NONE) {
      this.thrown += FIRST_NUMBER;
      throw Object.assign(new Error("busy after COMMIT"), { errcode: SQLITE_BUSY });
    }
  }
}

type Holder = ReturnType<ReturnType<typeof process.getBuiltinModule<"node:child_process">>["spawn"]>;

function spawnLockHolder(dbPath: string): Holder {
  const { spawn } = process.getBuiltinModule("node:child_process");
  return spawn(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require('node:sqlite');const db = new DatabaseSync(process.argv[1]);db.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE');process.stdout.write('locked');setTimeout(() => { db.exec('COMMIT'); db.close(); }, ${String(HOLD_MS)});`,
      dbPath,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
}

interface LockHolder {
  readonly locked: Promise<readonly unknown[]>;
  readonly exited: Promise<readonly unknown[]>;
}

async function rejectEarlyExit(exited: Promise<readonly unknown[]>): Promise<never> {
  await exited;
  throw new Error("Lock holder exited without reporting a lock");
}

function holdExclusiveLock(dbPath: string): LockHolder {
  const holder = spawnLockHolder(dbPath);
  const { stdout } = holder;
  if (!stdout) {
    throw new Error("Child process has no stdout");
  }
  const nodeSignals = process.getBuiltinModule("node:events");
  const exited = nodeSignals.once(holder, "exit");
  const locked = Promise.race([nodeSignals.once(stdout, "data"), rejectEarlyExit(exited)]);
  return { exited, locked };
}

const BASE_SCHEMA = [
  `CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL)`,
  `CREATE TABLE disposition (event_id TEXT NOT NULL, thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer))`,
  `CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch))`,
  `CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, base_oid TEXT, behind_by INTEGER, status TEXT NOT NULL, since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch))`,
  `CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT)`,
];
const V2_SCHEMA = [
  `CREATE TABLE judge_hold (card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)`,
  `CREATE TABLE judge_session (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL, moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT, posted_at TEXT)`,
  `CREATE TABLE ping_answer (trigger_id TEXT PRIMARY KEY, card_id TEXT NOT NULL, state TEXT NOT NULL, session_id TEXT, reason TEXT)`,
];

function makeVersionedFile(sandbox: Sandbox, path: string, version: typeof FIRST_NUMBER | typeof SECOND_NUMBER): void {
  const db = sandbox.databaseAt(path);
  try {
    for (const statement of BASE_SCHEMA) {
      db.exec(statement);
    }
    if (version === SECOND_NUMBER) {
      for (const statement of V2_SCHEMA) {
        db.exec(statement);
      }
    }
    db.exec(`PRAGMA user_version = ${String(version)}`);
  } finally {
    db.close();
  }
}

function userVersion(sandbox: Sandbox, path: string): number {
  const db = sandbox.databaseAt(path, true);
  try {
    const row = db.prepare("PRAGMA user_version").get();
    if (!row) {
      throw new Error("PRAGMA user_version returned no row");
    }
    return Number(row["user_version"]);
  } finally {
    db.close();
  }
}

interface SharedStores {
  readonly kitchen: ReturnType<Sandbox["openKitchen"]>;
  readonly plans: ReturnType<Sandbox["openPlans"]>;
}

function openBoth(sandbox: Sandbox, path: string, plansFirst: boolean): SharedStores {
  if (plansFirst) {
    const plans = sandbox.openPlans(path);
    return { kitchen: sandbox.openKitchen(path), plans };
  }
  const kitchen = sandbox.openKitchen(path);
  return { kitchen, plans: sandbox.openPlans(path) };
}

function assertSharedSchema(
  sandbox: Sandbox,
  version: typeof NONE | typeof FIRST_NUMBER | typeof SECOND_NUMBER,
  plansFirst: boolean,
): void {
  const path = `${sandbox.dir}/shared-${String(version)}-${String(plansFirst)}.db`;
  if (version !== NONE) {
    makeVersionedFile(sandbox, path, version);
  }
  const { kitchen, plans } = openBoth(sandbox, path, plansFirst);
  expect(userVersion(sandbox, path)).toBe(SECOND_NUMBER);
  expect(kitchen.userVersion()).toBe(SECOND_NUMBER);
  expect(plans.load(PLAN)).toBeNull();
}

function assertAllSharedSchemas(sandbox: Sandbox): void {
  for (const version of [NONE, FIRST_NUMBER, SECOND_NUMBER] as const) {
    for (const plansFirst of [true, false]) {
      assertSharedSchema(sandbox, version, plansFirst);
    }
  }
}

it("shares one file with KitchenStore in either order on fresh, v1 and v2 files", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore(assertAllSharedSchemas);
});

it("writes a committed command once when the after-commit point throws busy", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const busy = new CommitBusyFault();
    const faulty = sandbox.openPlans(sandbox.dbPath, busy);
    initialPlan(faulty);
    busy.armed = true;
    expect(() =>
      faulty.act({
        action: { kind: "question", options: ["a"], text: "Which?" },
        at: AT,
        by: JUDGE,
        planId: PLAN,
      }),
    ).toThrow("busy after COMMIT");
    expect(busy.thrown).toBe(FIRST_NUMBER);
    expect(sandbox.rows("SELECT number FROM plan_question")).toHaveLength(FIRST_NUMBER);
  });
});

it("waits for a busy kitchen.db to be released and then opens", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore(async (sandbox) => {
    const { locked, exited } = holdExclusiveLock(sandbox.dbPath);
    try {
      await locked;
      const store = sandbox.openPlans();
      expect(store.load(PLAN)).toBeNull();
    } finally {
      await exited;
    }
  });
});

it("closes its handle when start-up fails, so the file can be removed", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore(async (sandbox) => {
    const { rm, writeFile } = process.getBuiltinModule("node:fs/promises");
    await writeFile(
      sandbox.dbPath,
      "this is not a sqlite database, but it is longer than a header page would allow it to be",
    );
    expect(() => new SqlitePlanStore(sandbox.dbPath)).toThrow("file is not a database");
    await expect(rm(sandbox.dir, { force: true, recursive: true })).resolves.toBeUndefined();
  });
});

const THIRD_NUMBER = 3;

const V2_PLAN_DDL = [
  "CREATE TABLE plan_schema (version INTEGER NOT NULL)",
  "CREATE TABLE plan (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, repo TEXT, status TEXT NOT NULL, current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER, skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT)",
  "CREATE TABLE plan_revision (plan_id TEXT NOT NULL, number INTEGER NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL, written_by_session TEXT, written_by TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE plan_step (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, repo TEXT, depends_on TEXT NOT NULL, substeps TEXT NOT NULL, PRIMARY KEY (plan_id, rev, key))",
  "CREATE TABLE plan_step_run (plan_id TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL, session TEXT, review_session TEXT, pr_url TEXT, notes TEXT, releases INTEGER NOT NULL DEFAULT 0, verdicts INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (plan_id, key))",
  "CREATE TABLE plan_question (plan_id TEXT NOT NULL, number INTEGER NOT NULL, text TEXT NOT NULL, options TEXT NOT NULL, recommended TEXT, assumption TEXT, answer TEXT, answered_by TEXT, answered_at TEXT, incorporated_in INTEGER, answered_rev INTEGER, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE plan_validation (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL, verdict TEXT NOT NULL, concerns TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (plan_id, rev, session))",
  "CREATE TABLE plan_decision (plan_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, rev INTEGER, by TEXT NOT NULL, reason TEXT, at TEXT NOT NULL, PRIMARY KEY (plan_id, seq))",
  "CREATE TABLE plan_work (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, role TEXT NOT NULL, step_key TEXT, rev INTEGER NOT NULL, executor TEXT, resume_from TEXT, brief TEXT, requested_by TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, matched_requests TEXT NOT NULL DEFAULT '[]')",
  "CREATE TABLE plan_run (id TEXT PRIMARY KEY, work_id TEXT NOT NULL, plan_id TEXT NOT NULL, role TEXT NOT NULL, step_key TEXT, token_hash TEXT NOT NULL UNIQUE, handle TEXT, status TEXT NOT NULL, outcome TEXT, concern TEXT, session_file TEXT, questions_at_start INTEGER NOT NULL DEFAULT 0, questions_at_end INTEGER, started_at TEXT NOT NULL, ended_at TEXT, trigger_emitted_at TEXT)",
];

function seedV2Validations(db: ReturnType<Sandbox["databaseAt"]>): void {
  const insertVal = db.prepare(
    "INSERT INTO plan_validation (plan_id, rev, session, verdict, concerns, at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insertVal.run(PLAN, FIRST_NUMBER, "sess-b", "not_ready", "   ", "2026-12-08T00:02:00.000Z");
  insertVal.run(PLAN, FIRST_NUMBER, "sess-a", "not_ready", "missing tests", "2026-12-08T00:01:00.000Z");
  insertVal.run(PLAN, SECOND_NUMBER, "sess-c", "ready", "minor style note", "2026-12-08T00:03:00.000Z");
  insertVal.run(PLAN, SECOND_NUMBER, "sess-d", "ready", "   ", "2026-12-08T00:04:00.000Z");
  insertVal.run(PLAN, THIRD_NUMBER, "sess-e", "not_ready", "still broken", "2026-12-08T00:05:00.000Z");
}

function seedV2Database(sandbox: Sandbox): void {
  const db = sandbox.databaseAt(sandbox.dbPath);
  try {
    for (const stmt of V2_PLAN_DDL) {
      db.exec(stmt);
    }
    db.prepare("INSERT INTO plan_schema (version) VALUES (?)").run(SECOND_NUMBER);
    db.prepare(
      "INSERT INTO plan (id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at) VALUES (?, ?, NULL, 'pending_approval', 3, 'h3', NULL, NULL, NULL, 'github:1', ?, NULL)",
    ).run(PLAN, CARD, AT);
    for (const rev of [FIRST_NUMBER, SECOND_NUMBER, THIRD_NUMBER]) {
      db.prepare(
        "INSERT INTO plan_revision (plan_id, number, body, hash, written_by_session, written_by, saved_at) VALUES (?, ?, ?, ?, 'writersess000001', 'github:1', ?)",
      ).run(PLAN, rev, `Rev ${String(rev)}`, `h${String(rev)}`, AT);
    }
    seedV2Validations(db);
  } finally {
    db.close();
  }
}

it(
  "v2 → v3: not_ready with text → blocker, blank → '(no text recorded)', ready with text → warning, empty → none; two legacy sessions on one revision numbered by at then session; a force-submitted pending plan with a migrated blocker cannot be approved",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      seedV2Database(sandbox);
      const store = sandbox.openPlans();
      const rows = sandbox
        .rows("SELECT rev, number, session, level, text FROM plan_finding ORDER BY rev ASC, number ASC")
        .map((row) => Object.fromEntries(Object.entries(row)));
      expect(rows).toStrictEqual([
        { level: "blocker", number: FIRST_NUMBER, rev: FIRST_NUMBER, session: "sess-a", text: "missing tests" },
        { level: "blocker", number: SECOND_NUMBER, rev: FIRST_NUMBER, session: "sess-b", text: "(no text recorded)" },
        { level: "warning", number: FIRST_NUMBER, rev: SECOND_NUMBER, session: "sess-c", text: "minor style note" },
        { level: "blocker", number: FIRST_NUMBER, rev: THIRD_NUMBER, session: "sess-e", text: "still broken" },
      ]);
      expect(store.load(PLAN)).toMatchObject({ status: "pending_approval" });
      const approve = store.act({ action: { kind: "approve", rev: THIRD_NUMBER }, at: AT, by: OWNER, planId: PLAN });
      expect(approve.kind).toBe("refused");
      expect(store.load(PLAN)).toMatchObject({ status: "pending_approval" });
    });
  },
);
