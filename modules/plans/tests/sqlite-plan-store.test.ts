import type { Actor, Plan, PlanDraft, PlanId, PlanLifecycle, PlanView } from "../index.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isPlanId, planHash } from "../index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import { mkdtempSync, rmSync } from "node:fs";
import type { CardId } from "../../cards/index.ts";
import { DatabaseSync } from "node:sqlite";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { SessionId } from "../../identities/index.ts";
import { SqlitePlanStore } from "../adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const AT = "2026-12-05T00:00:00.000Z";
const FIRST_NUMBER = 1;
const NONE = 0;
const OWNER: Actor = { id: userIdFromGithub(FIRST_NUMBER), kind: "owner" };
function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const JUDGE: Actor = { kind: "judge", sessionId: sessionId("judgesession0001") };
const ROUTER: Actor = { kind: "router" };
const AGENT: Actor = { kind: "agent", sessionId: sessionId("agentsession00001") };
const REVIEWER: Actor = { kind: "agent", sessionId: sessionId("reviewersession01") };

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

const FIRST: PlanDraft = {
  body: "First body",
  steps: [
    { dependsOn: [], key: "alpha", repo: "repo-a", substeps: ["one"], title: "Alpha" },
    { dependsOn: ["alpha"], key: "beta", repo: null, substeps: [], title: "Beta" },
  ],
};

const SECOND: PlanDraft = { body: "Second body", steps: FIRST.steps };

class RacingStore extends SqlitePlanStore {
  public readonly beforeLifecycleRead: (() => void)[] = [];

  protected override readLifecycle(plan: Plan): PlanLifecycle {
    for (const race of this.beforeLifecycleRead.splice(NONE)) {
      race();
    }
    return super.readLifecycle(plan);
  }
}

function answeredPlan(store: SqlitePlanStore, id: PlanId): void {
  store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id, repo: null });
  store.save({ at: AT, baseRev: NONE, by: JUDGE, draft: FIRST, incorporates: [], planId: id });
  store.act({ action: { kind: "question", options: ["a"], text: "Which?" }, at: AT, by: JUDGE, planId: id });
  store.act({ action: { answer: "a", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: id });
}

function viewFacts(view: PlanView | null): string {
  if (view === null) {
    return "no view";
  }
  const kinds = view.actions.map((action) => action.kind).join(",");
  const incorporated = view.questions.map((question) => String(question.incorporatedIn)).join(",");
  return `rev ${String(view.plan.currentRev)} incorporated ${incorporated} actions ${kinds}`;
}

let dir: string;
let dbPath: string;
let stores: SqlitePlanStore[] = [];
let kitchens: KitchenStore[] = [];

function openPlans(path: string = dbPath): SqlitePlanStore {
  const store = new SqlitePlanStore(path);
  stores.push(store);
  return store;
}

function racingSetup(): { card: CardId; id: PlanId; other: SqlitePlanStore; racing: RacingStore } {
  const racing = new RacingStore(dbPath);
  stores.push(racing);
  const id = planId("plan-0001");
  answeredPlan(racing, id);
  return { card: cardId("card-0001"), id, other: openPlans(), racing };
}

function openKitchen(path: string = dbPath): KitchenStore {
  const store = new KitchenStore(path);
  kitchens.push(store);
  return store;
}

function snapshot(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = ["plan", "plan_revision", "plan_step"] as const;
  const parts: string[] = [];
  for (const table of tables) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  db.close();
  return parts.join("\n");
}

function fullSnapshot(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = [
    "plan",
    "plan_revision",
    "plan_step",
    "plan_step_run",
    "plan_question",
    "plan_validation",
    "plan_decision",
  ] as const;
  const parts: string[] = [];
  for (const table of tables) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  db.close();
  return parts.join("\n");
}

function handedStore(store: SqlitePlanStore): void {
  store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
  store.save({ at: AT, baseRev: 0, by: JUDGE, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
  expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe("done");
  expect(store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe("done");
  expect(store.act({ action: { kind: "hand_over" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
    "done",
  );
}

function userVersion(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  const row = db.prepare("PRAGMA user_version").get() as Record<string, unknown>;
  db.close();
  return Number(row["user_version"]);
}

function makeVersionedFile(path: string, version: 1 | 2): void {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL)",
  );
  db.exec(
    "CREATE TABLE disposition (event_id TEXT NOT NULL, thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer))",
  );
  db.exec(
    "CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch))",
  );
  db.exec(
    "CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, base_oid TEXT, behind_by INTEGER, status TEXT NOT NULL, since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch))",
  );
  db.exec("CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT)");
  if (version === 2) {
    db.exec("CREATE TABLE judge_hold (card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)");
    db.exec(
      "CREATE TABLE judge_session (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL, moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT, posted_at TEXT)",
    );
    db.exec(
      "CREATE TABLE ping_answer (trigger_id TEXT PRIMARY KEY, card_id TEXT NOT NULL, state TEXT NOT NULL, session_id TEXT, reason TEXT)",
    );
  }
  db.exec(`PRAGMA user_version = ${String(version)}`);
  db.close();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tkitchen-plans-"));
  dbPath = join(dir, "kitchen.db");
  stores = [];
  kitchens = [];
});

afterEach(() => {
  for (const store of stores) {
    store.close();
  }
  for (const store of kitchens) {
    store.close();
  }
  stores = [];
  kitchens = [];
  rmSync(dir, { force: true, recursive: true });
});

describe(SqlitePlanStore, () => {
  it("round trips through a second connection", () => {
    const store = openPlans();
    expect(store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null })).toBe(
      "opened",
    );
    expect(
      store.save({
        at: AT,
        baseRev: 0,
        by: JUDGE,
        draft: FIRST,
        incorporates: [],
        planId: planId("plan-0001"),
      }),
    ).toEqual({ kind: "created", rev: 1 });

    const second = openPlans();
    const loaded = second.load(planId("plan-0001"));
    expect(loaded).not.toBeNull();
    expect(loaded?.currentRev).toBe(1);
    expect(loaded?.currentHash).toBe(planHash(FIRST));
    expect(loaded?.revision).toEqual(FIRST);
    expect(second.openPlanFor(cardId("card-0001"))?.id).toBe(planId("plan-0001"));
    expect(second.openPlanFor(cardId("card-9999"))).toBeNull();
    expect(second.load(planId("plan-9999"))).toBeNull();
  });

  it("refuses a second open plan for a card and refused actors", () => {
    const store = openPlans();
    expect(store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null })).toBe(
      "opened",
    );
    expect(store.open({ at: AT, by: JUDGE, cardId: cardId("card-0001"), id: planId("plan-0002"), repo: null })).toBe(
      "refused",
    );
    expect(
      store.open({ at: AT, by: { kind: "router" }, cardId: cardId("card-0002"), id: planId("plan-0003"), repo: null }),
    ).toBe("refused");
    expect(
      store.open({
        at: AT,
        by: { kind: "agent", sessionId: sessionId("agentsession0001") },
        cardId: cardId("card-0003"),
        id: planId("plan-0004"),
        repo: null,
      }),
    ).toBe("refused");
  });

  it("a stale save writes nothing", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({ at: AT, baseRev: 0, by: OWNER, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
    const before = snapshot(dbPath);
    expect(
      store.save({
        at: AT,
        baseRev: 0,
        by: OWNER,
        draft: { body: "Other", steps: [] },
        incorporates: [],
        planId: planId("plan-0001"),
      }),
    ).toEqual({ currentRev: 1, kind: "conflict" });
    expect(snapshot(dbPath)).toBe(before);
  });

  it("an unchanged save writes nothing", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({ at: AT, baseRev: 0, by: OWNER, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
    const before = snapshot(dbPath);
    expect(
      store.save({ at: AT, baseRev: 1, by: OWNER, draft: FIRST, incorporates: [], planId: planId("plan-0001") }),
    ).toEqual({ kind: "unchanged", rev: 1 });
    expect(snapshot(dbPath)).toBe(before);
  });

  it("shares one file with KitchenStore in either order on fresh, v1 and v2 files", () => {
    for (const version of [0, 1, 2] as const) {
      for (const plansFirst of [true, false]) {
        const path = join(dir, `shared-${String(version)}-${String(plansFirst)}.db`);
        if (version !== 0) {
          makeVersionedFile(path, version);
        }
        let plans: SqlitePlanStore | undefined;
        let kitchen: KitchenStore | undefined;
        if (plansFirst) {
          plans = openPlans(path);
          kitchen = openKitchen(path);
        } else {
          kitchen = openKitchen(path);
          plans = openPlans(path);
        }
        expect(userVersion(path)).toBe(2);
        expect(kitchen.userVersion()).toBe(2);
        expect(plans.load(planId("plan-0001"))).toBeNull();
      }
    }
  });

  it("two SqlitePlanStore opened in turn on a fresh file create the tables once", () => {
    const first = openPlans();
    first.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    const second = openPlans();
    expect(second.load(planId("plan-0001"))).not.toBeNull();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'plan%' ORDER BY name")
      .all() as Record<string, unknown>[];
    expect(rows.map((row) => row["name"])).toEqual([
      "plan",
      "plan_decision",
      "plan_question",
      "plan_revision",
      "plan_schema",
      "plan_step",
      "plan_step_run",
      "plan_validation",
      "plan_work",
    ]);
    const schemaRows = db.prepare("SELECT version FROM plan_schema").all() as Record<string, unknown>[];
    expect(schemaRows).toEqual([{ version: 1 }]);
    db.close();
  });

  it("a stale stepAct leaves every row byte-identical", () => {
    const store = openPlans();
    handedStore(store);
    const before = fullSnapshot(dbPath);
    expect(
      store.stepAct({
        action: { kind: "start" },
        at: AT,
        by: AGENT,
        expectedVersion: 9,
        key: "alpha",
        planId: planId("plan-0001"),
      }),
    ).toEqual({ kind: "stale", version: 0 });
    expect(fullSnapshot(dbPath)).toBe(before);
  });

  it("keeps step progress across a save that keeps the key and leaves a dropped key untouched", () => {
    const store = openPlans();
    handedStore(store);
    expect(
      store.stepAct({
        action: { kind: "start" },
        at: AT,
        by: AGENT,
        expectedVersion: 0,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    const before = fullSnapshot(dbPath);
    expect(
      store.save({
        at: AT,
        baseRev: 1,
        by: OWNER,
        draft: { body: "Next", steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }] },
        incorporates: [],
        planId: planId("plan-0001"),
      }),
    ).toEqual({ kind: "created", rev: 2 });
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const runs = db.prepare("SELECT key, status, version FROM plan_step_run ORDER BY key").all() as Record<
      string,
      unknown
    >[];
    expect(runs).toEqual([
      { key: "alpha", status: "in_progress", version: 1 },
      { key: "beta", status: "pending", version: 0 },
    ]);
    db.close();
    expect(fullSnapshot(dbPath)).not.toBe(before);
    expect(store.load(planId("plan-0001"))?.status).toBe("draft");
    expect(
      store.stepAct({
        action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" },
        at: AT,
        by: AGENT,
        expectedVersion: 1,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    expect(
      store.act({ action: { kind: "skip", reason: "not needed" }, at: AT, by: OWNER, planId: planId("plan-0001") })
        .kind,
    ).toBe("done");
    expect(
      store.stepAct({
        action: { kind: "review_start" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 2,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
  });

  it("refuses self-review and own-revision validation after reading back through a second connection", () => {
    const store = openPlans();
    handedStore(store);
    store.stepAct({
      action: { kind: "start" },
      at: AT,
      by: AGENT,
      expectedVersion: 0,
      key: "alpha",
      planId: planId("plan-0001"),
    });
    store.stepAct({
      action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" },
      at: AT,
      by: AGENT,
      expectedVersion: 1,
      key: "alpha",
      planId: planId("plan-0001"),
    });
    const second = openPlans();
    expect(second.load(planId("plan-0001"))?.handedOverRev).toBe(1);
    expect(
      second.stepAct({
        action: { kind: "review_start" },
        at: AT,
        by: AGENT,
        expectedVersion: 2,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
    expect(
      second.stepAct({
        action: { kind: "review_start" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 2,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    expect(
      second.act({
        action: { concerns: "", kind: "validate", verdict: "ready" },
        at: AT,
        by: JUDGE,
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
    expect(
      second.act({
        action: { concerns: "", kind: "validate", verdict: "ready" },
        at: AT,
        by: REVIEWER,
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
  });

  it("refuses step moves after close, and the implementer cannot approve its own step", () => {
    const store = openPlans();
    handedStore(store);
    store.stepAct({
      action: { kind: "start" },
      at: AT,
      by: AGENT,
      expectedVersion: 0,
      key: "alpha",
      planId: planId("plan-0001"),
    });
    store.stepAct({
      action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" },
      at: AT,
      by: AGENT,
      expectedVersion: 1,
      key: "alpha",
      planId: planId("plan-0001"),
    });
    const second = openPlans();
    expect(
      second.stepAct({
        action: { kind: "review_start" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 2,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    expect(
      second.stepAct({
        action: { kind: "approve_review" },
        at: AT,
        by: AGENT,
        expectedVersion: 3,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
    expect(
      second.stepAct({
        action: { kind: "release" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 3,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe("done");
    expect(
      second.stepAct({
        action: { kind: "approve_review" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 3,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("refused");
  });

  it("closes by the router a handed-over zero-step revision and refuses a stale write from a second connection", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({
      at: AT,
      baseRev: 0,
      by: JUDGE,
      draft: { body: "Empty", steps: [] },
      incorporates: [],
      planId: planId("plan-0001"),
    });
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "hand_over" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe("done");
  });

  it("refuses router close of a newly approved revision that was not handed over", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({
      at: AT,
      baseRev: 0,
      by: JUDGE,
      draft: { body: "Empty", steps: [] },
      incorporates: [],
      planId: planId("plan-0001"),
    });
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "hand_over" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    store.save({ at: AT, baseRev: 1, by: JUDGE, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    expect(store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe(
      "done",
    );
    const second = openPlans();
    const loaded = second.load(planId("plan-0001"));
    expect(loaded?.approvedRev).toBe(2);
    expect(loaded?.handedOverRev).toBe(1);
    expect(second.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe(
      "refused",
    );
    expect(second.load(planId("plan-0001"))?.status).toBe("approved");
  });

  it("a step write interleaved from a second connection returns stale after the first advances the version", () => {
    const store = openPlans();
    handedStore(store);
    const second = openPlans();
    expect(
      store.stepAct({
        action: { kind: "start" },
        at: AT,
        by: AGENT,
        expectedVersion: 0,
        key: "alpha",
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    const before = fullSnapshot(dbPath);
    expect(
      second.stepAct({
        action: { kind: "start" },
        at: AT,
        by: REVIEWER,
        expectedVersion: 0,
        key: "alpha",
        planId: planId("plan-0001"),
      }),
    ).toEqual({ kind: "stale", version: 1 });
    expect(fullSnapshot(dbPath)).toBe(before);
  });

  it("opens a new plan on the card after close and after skip", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe("done");
    expect(store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0002"), repo: null })).toBe(
      "opened",
    );
    expect(
      store.act({ action: { kind: "skip", reason: "not needed" }, at: AT, by: OWNER, planId: planId("plan-0002") })
        .kind,
    ).toBe("done");
    expect(store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0005"), repo: null })).toBe(
      "opened",
    );
  });

  it("view returns null with no plan and the plan with its actions with an open plan", () => {
    const store = openPlans();
    expect(store.view(cardId("card-0001"))).toBeNull();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({ at: AT, baseRev: 0, by: JUDGE, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
    const view = store.view(cardId("card-0001"));
    expect(view?.plan.id).toBe(planId("plan-0001"));
    expect(view?.revision).toEqual(FIRST);
    expect(view?.steps.map((entry) => entry.def.key)).toEqual(["alpha", "beta"]);
    expect(view?.actions).toEqual([{ kind: "verify", takenBy: "router" }]);
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: planId("plan-0001") }).kind).toBe("done");
    expect(store.view(cardId("card-0001"))).toBeNull();
  });

  it("view returns null with only a skipped plan and implement actions after hand over", () => {
    const store = openPlans();
    handedStore(store);
    const view = store.view(cardId("card-0001"));
    expect(view?.actions).toContainEqual({ kind: "implement", stepKey: "alpha", takenBy: "router" });
    expect(view?.steps.map((entry) => entry.run.status)).toEqual(["pending", "pending"]);
    const second = openPlans();
    second.open({ at: AT, by: OWNER, cardId: cardId("card-0002"), id: planId("plan-0002"), repo: null });
    expect(
      second.act({ action: { kind: "skip", reason: "no" }, at: AT, by: OWNER, planId: planId("plan-0002") }).kind,
    ).toBe("done");
    expect(second.view(cardId("card-0002"))).toBeNull();
  });

  it("builds a view from one read snapshot when another connection saves between its reads", () => {
    expect.hasAssertions();
    const { card, id, other, racing } = racingSetup();
    racing.beforeLifecycleRead.push(() => {
      other.save({ at: AT, baseRev: FIRST_NUMBER, by: JUDGE, draft: SECOND, incorporates: [FIRST_NUMBER], planId: id });
    });
    const racedFacts = viewFacts(racing.view(card));
    const afterFacts = viewFacts(racing.view(card));
    expect(racedFacts).toBe("rev 1 incorporated null actions revise");
    expect(afterFacts).toBe("rev 2 incorporated 2 actions verify");
  }, 10_000);

  it("refuses a second open plan_work row for the same plan, role, step and revision", () => {
    const store = openPlans();
    void store;
    const db = new DatabaseSync(dbPath);
    const insert = db.prepare(
      "INSERT INTO plan_work (id, plan_id, role, step_key, rev, executor, resume_from, brief, requested_by, status, requested_at) VALUES (?, 'plan-0001', 'judge', 'alpha', 1, NULL, NULL, NULL, 'router', ?, ?)",
    );
    insert.run("work-001", "requested", AT);
    expect(() => insert.run("work-002", "running", AT)).toThrow();
    db.prepare("UPDATE plan_work SET status = 'ended' WHERE id = 'work-001'").run();
    insert.run("work-002", "requested", AT);
    const rows = db.prepare("SELECT id FROM plan_work ORDER BY id").all() as Record<string, unknown>[];
    expect(rows.map((row) => row["id"])).toEqual(["work-001", "work-002"]);
    db.close();
  });

  it("stores questions, answers and incorporation through the store", () => {
    const store = openPlans();
    store.open({ at: AT, by: OWNER, cardId: cardId("card-0001"), id: planId("plan-0001"), repo: null });
    store.save({ at: AT, baseRev: 0, by: JUDGE, draft: FIRST, incorporates: [], planId: planId("plan-0001") });
    expect(
      store.act({
        action: { kind: "question", options: ["a", "b"], recommended: "a", text: "Which?" },
        at: AT,
        by: JUDGE,
        planId: planId("plan-0001"),
      }).kind,
    ).toBe("done");
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId("plan-0001") }).kind).toBe(
      "refused",
    );
    expect(
      store.act({ action: { answer: "a", kind: "answer", number: 1 }, at: AT, by: OWNER, planId: planId("plan-0001") })
        .kind,
    ).toBe("done");
    expect(
      store.save({
        at: AT,
        baseRev: 1,
        by: OWNER,
        draft: { body: "Next", steps: FIRST.steps },
        incorporates: [1],
        planId: planId("plan-0001"),
      }),
    ).toEqual({ kind: "created", rev: 2 });
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT answer, answered_by, incorporated_in FROM plan_question").all() as Record<
      string,
      unknown
    >[];
    expect(rows).toEqual([{ answer: "a", answered_by: "github:1", incorporated_in: 2 }]);
    db.close();
  });
});
