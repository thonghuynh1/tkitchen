import { AT, FIRST_NUMBER, NONE, OWNER, PLAN, SECOND_NUMBER } from "./sqlite-plan-store-fixture.ts";
import type { Actor, PlanDraft, PlanFinding } from "../index.ts";
import { expect, it } from "vitest";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import type { SqlitePlanStore } from "../adapters.ts";
import { initialPlan } from "./sqlite-plan-store-setup.ts";
import { isSessionId } from "../../identities/index.ts";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

const THIRD_NUMBER = 3;

function draftOf(body: string): PlanDraft {
  return { body, steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }] };
}

function agentActor(session: string): Actor {
  if (!isSessionId(session)) {
    throw new Error(`invalid session id: ${session}`);
  }
  return { kind: "agent", sessionId: session };
}

const PLANNER = agentActor("plannersession001");
const VERIFIER_A = agentActor("verifiersess00001");
const VERIFIER_B = agentActor("verifiersess00002");

function saveRev(store: SqlitePlanStore, baseRev: number, body: string): void {
  const saved = store.save({ at: AT, baseRev, by: PLANNER, draft: draftOf(body), incorporates: [], planId: PLAN });
  expect(saved.kind).toBe("created");
}

function mustState(store: SqlitePlanStore): NonNullable<ReturnType<SqlitePlanStore["loadState"]>> {
  const state = store.loadState(PLAN);
  if (state === null) {
    throw new Error("expected plan state");
  }
  return state;
}

function plainRows(sandbox: Sandbox, sql: string): readonly Readonly<Record<string, unknown>>[] {
  return sandbox.rows(sql).map((row) => Object.fromEntries(Object.entries(row)));
}

function openBlockersOf(state: NonNullable<ReturnType<SqlitePlanStore["loadState"]>>): readonly PlanFinding[] {
  return state.validations
    .flatMap((item) => item.findings)
    .filter((item) => item.level === "blocker" && item.addressedRev === null && item.ignoredReason === null);
}

it("warnings only → ready", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    const outcome = store.act({
      action: { findings: [{ level: "warning", text: "minor naming" }], kind: "validate", rev: FIRST_NUMBER },
      at: AT,
      by: VERIFIER_A,
      planId: PLAN,
    });
    expect(outcome.kind).toBe("done");
    const state = mustState(store);
    expect(state.validations).toHaveLength(FIRST_NUMBER);
    expect(state.validations[NONE]).toMatchObject({
      findings: [
        {
          addressedRev: null,
          ignoredReason: null,
          level: "warning",
          number: FIRST_NUMBER,
          rev: FIRST_NUMBER,
          text: "minor naming",
        },
      ],
      rev: FIRST_NUMBER,
      verdict: "ready",
    });
  });
});

it("one blocker → not_ready", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    const outcome = store.act({
      action: { findings: [{ level: "blocker", text: "missing rollback" }], kind: "validate", rev: FIRST_NUMBER },
      at: AT,
      by: VERIFIER_A,
      planId: PLAN,
    });
    expect(outcome.kind).toBe("done");
    const state = mustState(store);
    expect(state.validations[NONE]).toMatchObject({
      findings: [
        {
          addressedRev: null,
          ignoredReason: null,
          level: "blocker",
          number: FIRST_NUMBER,
          rev: FIRST_NUMBER,
          text: "missing rollback",
        },
      ],
      rev: FIRST_NUMBER,
      verdict: "not_ready",
    });
  });
});

const EXPECTED_MIXED_ROWS = [
  {
    addressed_rev: null,
    ignored_reason: null,
    level: "blocker",
    number: FIRST_NUMBER,
    rev: FIRST_NUMBER,
    text: "missing rollback",
  },
  {
    addressed_rev: null,
    ignored_reason: null,
    level: "warning",
    number: SECOND_NUMBER,
    rev: FIRST_NUMBER,
    text: "long function",
  },
  {
    addressed_rev: null,
    ignored_reason: null,
    level: "blocker",
    number: THIRD_NUMBER,
    rev: FIRST_NUMBER,
    text: "race condition",
  },
];

const EXPECTED_ANSWERED_ROWS = [
  { addressed_rev: THIRD_NUMBER, ignored_reason: null, level: "blocker", number: FIRST_NUMBER, rev: SECOND_NUMBER },
  {
    addressed_rev: null,
    ignored_reason: "kept existing public name",
    level: "warning",
    number: SECOND_NUMBER,
    rev: SECOND_NUMBER,
  },
  { addressed_rev: null, ignored_reason: null, level: "blocker", number: FIRST_NUMBER, rev: THIRD_NUMBER },
];

it("two blockers and one warning are all stored and both blockers open", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    const outcome = store.act({
      action: {
        findings: [
          { level: "blocker", text: "missing rollback" },
          { level: "warning", text: "long function" },
          { level: "blocker", text: "race condition" },
        ],
        kind: "validate",
        rev: FIRST_NUMBER,
      },
      at: AT,
      by: VERIFIER_A,
      planId: PLAN,
    });
    expect(outcome.kind).toBe("done");
    const rows = plainRows(
      sandbox,
      `SELECT rev, number, level, text, addressed_rev, ignored_reason FROM plan_finding WHERE plan_id = '${PLAN}' ORDER BY number ASC`,
    );
    expect(rows).toStrictEqual(EXPECTED_MIXED_ROWS);
    const state = mustState(store);
    const [firstValidation] = state.validations;
    expect(firstValidation).toMatchObject({ verdict: "not_ready" });
    expect(openBlockersOf(state)).toHaveLength(SECOND_NUMBER);
  });
});

const EXPECTED_TWO_SESSION_ROWS = [
  { level: "blocker", number: FIRST_NUMBER, rev: SECOND_NUMBER, session: "verifiersess00001", text: "first finding" },
  { level: "warning", number: SECOND_NUMBER, rev: SECOND_NUMBER, session: "verifiersess00002", text: "second finding" },
];

const EXPECTED_TWO_SESSION_VERDICTS = [
  { rev: SECOND_NUMBER, session: "verifiersess00001", verdict: "not_ready" },
  { rev: SECOND_NUMBER, session: "verifiersess00002", verdict: "not_ready" },
];

it("two verifier sessions on rev 2 get 2.1 and 2.2", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    saveRev(store, FIRST_NUMBER, "Rev 2");
    expect(
      store.act({
        action: { findings: [{ level: "blocker", text: "first finding" }], kind: "validate", rev: SECOND_NUMBER },
        at: AT,
        by: VERIFIER_A,
        planId: PLAN,
      }).kind,
    ).toBe("done");
    expect(
      store.act({
        action: { findings: [{ level: "warning", text: "second finding" }], kind: "validate", rev: SECOND_NUMBER },
        at: AT,
        by: VERIFIER_B,
        planId: PLAN,
      }).kind,
    ).toBe("done");
    const rows = plainRows(
      sandbox,
      `SELECT rev, number, session, level, text FROM plan_finding WHERE plan_id = '${PLAN}' ORDER BY rev ASC, number ASC`,
    );
    const validations = plainRows(
      sandbox,
      `SELECT rev, session, verdict FROM plan_validation WHERE plan_id = '${PLAN}' ORDER BY rev ASC, session ASC`,
    );
    expect([rows, validations]).toStrictEqual([EXPECTED_TWO_SESSION_ROWS, EXPECTED_TWO_SESSION_VERDICTS]);
  });
});

function setupRev2WithTwoFindings(store: SqlitePlanStore): void {
  initialPlan(store);
  saveRev(store, FIRST_NUMBER, "Rev 2");
  store.act({
    action: {
      findings: [
        { level: "blocker", text: "fix schema" },
        { level: "warning", text: "rename helper" },
      ],
      kind: "validate",
      rev: SECOND_NUMBER,
    },
    at: AT,
    by: VERIFIER_A,
    planId: PLAN,
  });
}

it("save answers 2.1 addressed and 2.2 ignored with reason; 3.1 stays open", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    setupRev2WithTwoFindings(store);
    const saved = store.save({
      answers: [
        { addressed: true, number: FIRST_NUMBER, rev: SECOND_NUMBER },
        { ignoredReason: "kept existing public name", number: SECOND_NUMBER, rev: SECOND_NUMBER },
      ],
      at: AT,
      baseRev: SECOND_NUMBER,
      by: OWNER,
      draft: draftOf("Rev 3"),
      incorporates: [],
      planId: PLAN,
    });
    expect(saved).toStrictEqual({ kind: "created", rev: THIRD_NUMBER });
    store.act({
      action: { findings: [{ level: "blocker", text: "new issue on rev 3" }], kind: "validate", rev: THIRD_NUMBER },
      at: AT,
      by: VERIFIER_B,
      planId: PLAN,
    });
    const rows = plainRows(
      sandbox,
      `SELECT rev, number, level, addressed_rev, ignored_reason FROM plan_finding WHERE plan_id = '${PLAN}' ORDER BY rev ASC, number ASC`,
    );
    expect(rows).toStrictEqual(EXPECTED_ANSWERED_ROWS);
  });
});
