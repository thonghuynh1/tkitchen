import {
  AT,
  CARD,
  FIRST,
  FIRST_NUMBER,
  JUDGE,
  NONE,
  OWNER,
  PLAN,
  cardId,
  planId,
  present,
  sessionId,
} from "./sqlite-plan-store-fixture.ts";
import { expect, it } from "vitest";
import { initialPlan, snapshot } from "./sqlite-plan-store-setup.ts";
import { plainRow, withPlanStore } from "./sqlite-plan-store-sandbox.ts";
import type { Plan } from "../index.ts";
import { planHash } from "../index.ts";

function expectStoredRevision(loaded: Plan | null): void {
  expect(loaded).not.toBeNull();
  expect(present(loaded).currentRev).toBe(FIRST_NUMBER);
  expect(present(loaded).currentHash).toBe(planHash(FIRST));
  expect(present(loaded).revision).toStrictEqual(FIRST);
}

it("round trips through a second connection", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    expect(store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null })).toBe("opened");
    expect(
      store.save({
        at: AT,
        baseRev: NONE,
        by: JUDGE,
        draft: FIRST,
        incorporates: [],
        planId: PLAN,
      }),
    ).toStrictEqual({ kind: "created", rev: FIRST_NUMBER });

    const second = sandbox.openPlans();
    const loaded = second.load(PLAN);
    expectStoredRevision(loaded);
    expect(present(second.openPlanFor(CARD)).id).toBe(PLAN);
    expect(second.openPlanFor(cardId("card-9999"))).toBeNull();
    expect(second.load(planId("plan-9999"))).toBeNull();
  });
});

it("refuses a second open plan for a card and refused actors", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    expect(store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null })).toBe("opened");
    expect(store.open({ at: AT, by: JUDGE, cardId: CARD, id: planId("plan-0002"), repo: null })).toBe("refused");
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
});

it("a stale save writes nothing", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store, OWNER);
    const before = snapshot(sandbox);
    expect(
      store.save({
        at: AT,
        baseRev: NONE,
        by: OWNER,
        draft: { body: "Other", steps: [] },
        incorporates: [],
        planId: PLAN,
      }),
    ).toStrictEqual({ currentRev: FIRST_NUMBER, kind: "conflict" });
    expect(snapshot(sandbox)).toBe(before);
  });
});

it("an unchanged save writes nothing", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store, OWNER);
    const before = snapshot(sandbox);
    expect(
      store.save({ at: AT, baseRev: FIRST_NUMBER, by: OWNER, draft: FIRST, incorporates: [], planId: PLAN }),
    ).toStrictEqual({ kind: "unchanged", rev: FIRST_NUMBER });
    expect(snapshot(sandbox)).toBe(before);
  });
});

it("two SqlitePlanStore opened in turn on a fresh file create the tables once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const first = sandbox.openPlans();
    first.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
    const second = sandbox.openPlans();
    expect(second.load(PLAN)).not.toBeNull();
    const rows = sandbox.rows(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'plan%' ORDER BY name",
    );
    expect(rows.map((row) => row["name"])).toStrictEqual([
      "plan",
      "plan_decision",
      "plan_finding",
      "plan_question",
      "plan_revision",
      "plan_run",
      "plan_run_session",
      "plan_schema",
      "plan_step",
      "plan_step_run",
      "plan_validation",
      "plan_work",
    ]);
    const schemaRows = sandbox.rows("SELECT version FROM plan_schema");
    expect(schemaRows.map((row) => plainRow(row))).toStrictEqual([{ version: 4 }]);
  });
});

it("opens a new plan on the card after close and after skip", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: PLAN }).kind).toBe("done");
    expect(store.open({ at: AT, by: OWNER, cardId: CARD, id: planId("plan-0002"), repo: null })).toBe("opened");
    expect(
      store.act({ action: { kind: "skip", reason: "not needed" }, at: AT, by: OWNER, planId: planId("plan-0002") })
        .kind,
    ).toBe("done");
    expect(store.open({ at: AT, by: OWNER, cardId: CARD, id: planId("plan-0005"), repo: null })).toBe("opened");
  });
});

it("refuses a second open plan_work row for the same plan, role, step and revision", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    sandbox.openPlans();
    const db = sandbox.databaseAt();
    const insert = db.prepare(
      "INSERT INTO plan_work (id, plan_id, role, step_key, rev, executor, resume_from, brief, requested_by, status, requested_at) VALUES (?, 'plan-0001', 'judge', 'alpha', 1, NULL, NULL, NULL, 'router', ?, ?)",
    );
    insert.run("work-001", "requested", AT);
    expect(() => insert.run("work-002", "running", AT)).toThrow("UNIQUE constraint failed");
    db.prepare("UPDATE plan_work SET status = 'ended' WHERE id = 'work-001'").run();
    insert.run("work-002", "requested", AT);
    const rows = db.prepare("SELECT id FROM plan_work ORDER BY id").all();
    expect(rows.map((row: Readonly<Record<string, unknown>>) => row["id"])).toStrictEqual(["work-001", "work-002"]);
    db.close();
  });
});
