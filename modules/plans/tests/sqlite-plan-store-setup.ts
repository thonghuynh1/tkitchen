import { AGENT, AT, CARD, FIRST, FIRST_NUMBER, JUDGE, NONE, OWNER, PLAN, ROUTER } from "./sqlite-plan-store-fixture.ts";
import type { Actor, PlanDraft, PlanView } from "../index.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import type { SqlitePlanStore } from "../adapters.ts";
import { expect } from "vitest";

const ALL_TABLES = [
  "plan",
  "plan_revision",
  "plan_step",
  "plan_step_run",
  "plan_question",
  "plan_validation",
  "plan_decision",
] as const;
const REVISION_TABLES = ["plan", "plan_revision", "plan_step"] as const;

function snapshot(sandbox: Sandbox, tables: readonly (typeof ALL_TABLES)[number][] = REVISION_TABLES): string {
  return tables
    .map((table) => `${table}:${JSON.stringify(sandbox.rows(`SELECT * FROM ${table} ORDER BY 1, 2, 3`))}`)
    .join("\n");
}

function fullSnapshot(sandbox: Sandbox): string {
  return snapshot(sandbox, ALL_TABLES);
}

function initialPlan(store: SqlitePlanStore, by: Actor = JUDGE, draft: PlanDraft = FIRST): void {
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  store.save({ at: AT, baseRev: NONE, by, draft, incorporates: [], planId: PLAN });
}

function handOver(store: SqlitePlanStore): void {
  expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: PLAN }).kind).toBe("done");
  expect(store.act({ action: { kind: "approve", rev: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN }).kind).toBe(
    "done",
  );
  expect(store.act({ action: { kind: "hand_over", rev: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN }).kind).toBe(
    "done",
  );
}

function handedStore(store: SqlitePlanStore): void {
  initialPlan(store);
  handOver(store);
}

function readyForReview(store: SqlitePlanStore): void {
  handedStore(store);
  store.stepAct({ action: { kind: "start" }, at: AT, by: AGENT, expectedVersion: NONE, key: "alpha", planId: PLAN });
  store.stepAct({
    action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" },
    at: AT,
    by: AGENT,
    expectedVersion: FIRST_NUMBER,
    key: "alpha",
    planId: PLAN,
  });
}

function viewFacts(view: PlanView | null): string {
  if (view === null) {
    return "no view";
  }
  const kinds = view.actions.map((action) => action.kind).join(",");
  const incorporated = view.questions.map((question) => String(question.incorporatedIn)).join(",");
  return `rev ${String(view.plan.currentRev)} incorporated ${incorporated} actions ${kinds}`;
}

export { fullSnapshot, handOver, handedStore, initialPlan, readyForReview, snapshot, viewFacts };
