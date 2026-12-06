import { AT, FIRST_NUMBER, JUDGE, NONE, PLAN, SECOND_NUMBER } from "./sqlite-plan-store-fixture.ts";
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
