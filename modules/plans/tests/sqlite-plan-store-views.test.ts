import {
  AT,
  CARD,
  FIRST,
  FIRST_NUMBER,
  JUDGE,
  NONE,
  OWNER,
  PLAN,
  ROUTER,
  SECOND,
  SECOND_NUMBER,
  THIRD_NUMBER,
  cardId,
  planId,
  present,
} from "./sqlite-plan-store-fixture.ts";
import type { Plan, PlanLifecycle, PlanView } from "../index.ts";
import { expect, it } from "vitest";
import { handedStore, initialPlan, viewFacts } from "./sqlite-plan-store-setup.ts";
import { plainRow, withPlanStore } from "./sqlite-plan-store-sandbox.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import { SqlitePlanStore } from "../adapters.ts";

class RacingStore extends SqlitePlanStore {
  public readonly beforeLifecycleRead: (() => void)[] = [];

  protected override readLifecycle(plan: Plan): PlanLifecycle {
    for (const race of this.beforeLifecycleRead.splice(NONE)) {
      race();
    }
    return super.readLifecycle(plan);
  }
}

function racingSetup(sandbox: Sandbox): { readonly racing: RacingStore; readonly other: SqlitePlanStore } {
  const racing = sandbox.trackPlan(new RacingStore(sandbox.dbPath));
  initialPlan(racing);
  racing.act({ action: { kind: "question", options: ["a"], text: "Which?" }, at: AT, by: JUDGE, planId: PLAN });
  racing.act({ action: { answer: "a", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN });
  return { other: sandbox.openPlans(), racing };
}

function expectDraftView(view: PlanView | null): void {
  const draft = present(view);
  expect(draft.plan.id).toBe(PLAN);
  expect(draft.revision).toStrictEqual(FIRST);
  expect(draft.steps.map((entry) => entry.def.key)).toStrictEqual(["alpha", "beta"]);
  expect(draft.actions).toStrictEqual([{ kind: "verify", takenBy: "router" }]);
}

it("view returns null with no plan and the plan with its actions with an open plan", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    expect(store.view(CARD)).toBeNull();
    initialPlan(store);
    const view = store.view(CARD);
    expectDraftView(view);
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: PLAN }).kind).toBe("done");
    expect(store.view(CARD)).toBeNull();
  });
});

it(
  "view returns null with only a skipped plan and implement actions after hand over",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      handedStore(store);
      const view = store.view(CARD);
      expect(present(view).actions).toContainEqual({ kind: "implement", stepKey: "alpha", takenBy: "router" });
      expect(present(view).steps.map((entry) => entry.run.status)).toStrictEqual(["pending", "pending"]);
      const second = sandbox.openPlans();
      second.open({ at: AT, by: OWNER, cardId: cardId("card-0002"), id: planId("plan-0002"), repo: null });
      expect(
        second.act({ action: { kind: "skip", reason: "no" }, at: AT, by: OWNER, planId: planId("plan-0002") }).kind,
      ).toBe("done");
      expect(second.view(cardId("card-0002"))).toBeNull();
    });
  },
);

it(
  "builds a view from one read snapshot when another connection saves between its reads",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const { other, racing } = racingSetup(sandbox);
      racing.beforeLifecycleRead.push(() => {
        other.save({
          answersRead: [{ answer: "a", number: FIRST_NUMBER }],
          at: AT,
          baseRev: FIRST_NUMBER,
          by: JUDGE,
          draft: SECOND,
          incorporates: [FIRST_NUMBER],
          planId: PLAN,
        });
      });
      const racedFacts = viewFacts(racing.view(CARD));
      const afterFacts = viewFacts(racing.view(CARD));
      expect(racedFacts).toBe("rev 1 incorporated null actions revise");
      expect(afterFacts).toBe("rev 2 incorporated 2 actions verify");
    });
  },
);

it("stores questions, answers and incorporation through the store", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    expect(
      store.act({
        action: { kind: "question", options: ["a", "b"], recommended: "a", text: "Which?" },
        at: AT,
        by: JUDGE,
        planId: PLAN,
      }).kind,
    ).toBe("done");
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: PLAN }).kind).toBe("refused");
    expect(
      store.act({ action: { answer: "a", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN })
        .kind,
    ).toBe("done");
    expect(
      store.save({
        answersRead: [{ answer: "a", number: FIRST_NUMBER }],
        at: AT,
        baseRev: FIRST_NUMBER,
        by: OWNER,
        draft: { body: "Next", steps: FIRST.steps },
        incorporates: [FIRST_NUMBER],
        planId: PLAN,
      }),
    ).toStrictEqual({ kind: "created", rev: SECOND_NUMBER });
    const rows = sandbox.rows("SELECT answer, answered_by, incorporated_in FROM plan_question");
    expect(rows.map((row) => plainRow(row))).toStrictEqual([
      { answer: "a", answered_by: "github:1", incorporated_in: SECOND_NUMBER },
    ]);
  });
});

it(
  "does not credit a replaced answer to a save based on the revision it was replaced at",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      initialPlan(store);
      store.act({
        action: { assumption: "A", kind: "question", options: ["A", "B"], text: "Which?" },
        at: AT,
        by: JUDGE,
        planId: PLAN,
      });
      store.act({ action: { answer: "B", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN });
      expect(
        store.save({
          at: AT,
          baseRev: FIRST_NUMBER,
          by: JUDGE,
          draft: SECOND,
          incorporates: [FIRST_NUMBER],
          planId: PLAN,
        }),
      ).toStrictEqual({
        kind: "created",
        rev: SECOND_NUMBER,
      });
      const replaced = store.view(CARD);
      expect(viewFacts(replaced)).toBe("rev 2 incorporated null actions revise");
      expect(
        store.save({
          at: AT,
          baseRev: SECOND_NUMBER,
          by: JUDGE,
          draft: FIRST,
          incorporates: [FIRST_NUMBER],
          planId: PLAN,
        }),
      ).toStrictEqual({
        kind: "created",
        rev: THIRD_NUMBER,
      });
      const incorporated = store.view(CARD);
      expect(viewFacts(incorporated)).toBe("rev 3 incorporated 3 actions verify");
    });
  },
);

it("credits an answer only to a save that read it, new or replaced", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store);
    store.act({
      action: { kind: "question", options: ["A", "B"], text: "Which?" },
      at: AT,
      by: JUDGE,
      planId: PLAN,
    });
    store.act({ action: { answer: "B", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN });
    store.save({ at: AT, baseRev: FIRST_NUMBER, by: JUDGE, draft: SECOND, incorporates: [FIRST_NUMBER], planId: PLAN });
    expect(viewFacts(store.view(CARD))).toBe("rev 2 incorporated null actions revise");
    store.save({
      answersRead: [{ answer: "A", number: FIRST_NUMBER }],
      at: AT,
      baseRev: SECOND_NUMBER,
      by: JUDGE,
      draft: FIRST,
      incorporates: [FIRST_NUMBER],
      planId: PLAN,
    });
    expect(viewFacts(store.view(CARD))).toBe("rev 3 incorporated null actions revise");
    store.save({
      answersRead: [{ answer: "B", number: FIRST_NUMBER }],
      at: AT,
      baseRev: THIRD_NUMBER,
      by: JUDGE,
      draft: SECOND,
      incorporates: [FIRST_NUMBER],
      planId: PLAN,
    });
    expect(viewFacts(store.view(CARD))).toBe("rev 4 incorporated 4 actions verify");
  });
});

function replacedAnswerPlan(first: SqlitePlanStore): void {
  initialPlan(first);
  first.act({
    action: { assumption: "A", kind: "question", options: ["A", "B"], text: "Which?" },
    at: AT,
    by: JUDGE,
    planId: PLAN,
  });
  first.act({ action: { answer: "B", kind: "answer", number: FIRST_NUMBER }, at: AT, by: OWNER, planId: PLAN });
}

function downgradeToEarlierSchema(sandbox: Sandbox): void {
  const raw = sandbox.databaseAt();
  raw.exec("ALTER TABLE plan_question DROP COLUMN answered_rev");
  raw.exec("ALTER TABLE plan_question ADD COLUMN replaced_rev INTEGER");
  raw.exec("UPDATE plan_question SET replaced_rev = 1");
  raw.close();
}

it("keeps the replacement fence of the earlier schema when it upgrades in place", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    replacedAnswerPlan(sandbox.openPlans());
    downgradeToEarlierSchema(sandbox);
    const upgraded = sandbox.openPlans();
    upgraded.save({
      at: AT,
      baseRev: FIRST_NUMBER,
      by: JUDGE,
      draft: SECOND,
      incorporates: [FIRST_NUMBER],
      planId: PLAN,
    });
    expect(viewFacts(upgraded.view(CARD))).toBe("rev 2 incorporated null actions revise");
  });
});
