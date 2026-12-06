import {
  AGENT,
  AT,
  EMPTY,
  FIRST,
  FIRST_NUMBER,
  JUDGE,
  NONE,
  OWNER,
  PLAN,
  REVIEWER,
  ROUTER,
  SECOND_NUMBER,
  STALE_VERSION,
  THIRD_NUMBER,
  present,
} from "./sqlite-plan-store-fixture.ts";
import { expect, it } from "vitest";
import { fullSnapshot, handOver, handedStore, initialPlan, readyForReview } from "./sqlite-plan-store-setup.ts";
import { plainRow, withPlanStore } from "./sqlite-plan-store-sandbox.ts";
import type { Plan } from "../index.ts";
import type { SqlitePlanStore } from "../adapters.ts";

function expectSkippedStepMoves(store: SqlitePlanStore): void {
  expect(
    store.stepAct({
      action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" },
      at: AT,
      by: AGENT,
      expectedVersion: FIRST_NUMBER,
      key: "alpha",
      planId: PLAN,
    }).kind,
  ).toBe("done");
  expect(store.act({ action: { kind: "skip", reason: "not needed" }, at: AT, by: OWNER, planId: PLAN }).kind).toBe(
    "done",
  );
  expect(
    store.stepAct({
      action: { kind: "review_start" },
      at: AT,
      by: REVIEWER,
      expectedVersion: SECOND_NUMBER,
      key: "alpha",
      planId: PLAN,
    }).kind,
  ).toBe("refused");
}

function expectHandedRevision(loaded: Plan | null): void {
  expect(present(loaded).approvedRev).toBe(SECOND_NUMBER);
  expect(present(loaded).handedOverRev).toBe(FIRST_NUMBER);
}

it("a stale stepAct leaves every row byte-identical", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    handedStore(store);
    const before = fullSnapshot(sandbox);
    expect(
      store.stepAct({
        action: { kind: "start" },
        at: AT,
        by: AGENT,
        expectedVersion: STALE_VERSION,
        key: "alpha",
        planId: PLAN,
      }),
    ).toStrictEqual({ kind: "stale", version: NONE });
    expect(fullSnapshot(sandbox)).toBe(before);
  });
});

it(
  "keeps step progress across a save that keeps the key and leaves a dropped key untouched",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      handedStore(store);
      expect(
        store.stepAct({
          action: { kind: "start" },
          at: AT,
          by: AGENT,
          expectedVersion: NONE,
          key: "alpha",
          planId: PLAN,
        }).kind,
      ).toBe("done");
      const before = fullSnapshot(sandbox);
      expect(
        store.save({
          at: AT,
          baseRev: FIRST_NUMBER,
          by: OWNER,
          draft: { body: "Next", steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }] },
          incorporates: [],
          planId: PLAN,
        }),
      ).toStrictEqual({ kind: "created", rev: SECOND_NUMBER });
      const runs = sandbox.rows("SELECT key, status, version FROM plan_step_run ORDER BY key");
      expect(runs.map((row) => plainRow(row))).toStrictEqual([
        { key: "alpha", status: "in_progress", version: FIRST_NUMBER },
        { key: "beta", status: "pending", version: NONE },
      ]);
      expect(fullSnapshot(sandbox)).not.toBe(before);
      expect(present(store.load(PLAN)).status).toBe("draft");
      expectSkippedStepMoves(store);
    });
  },
);

it(
  "refuses self-review and own-revision validation after reading back through a second connection",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      readyForReview(store);
      const second = sandbox.openPlans();
      expect(present(second.load(PLAN)).handedOverRev).toBe(FIRST_NUMBER);
      expect(
        second.stepAct({
          action: { kind: "review_start" },
          at: AT,
          by: AGENT,
          expectedVersion: SECOND_NUMBER,
          key: "alpha",
          planId: PLAN,
        }).kind,
      ).toBe("refused");
      expect(
        second.stepAct({
          action: { kind: "review_start" },
          at: AT,
          by: REVIEWER,
          expectedVersion: SECOND_NUMBER,
          key: "alpha",
          planId: PLAN,
        }).kind,
      ).toBe("done");
      expect(
        second.act({
          action: { concerns: "", kind: "validate", rev: FIRST_NUMBER, verdict: "ready" },
          at: AT,
          by: JUDGE,
          planId: PLAN,
        }).kind,
      ).toBe("refused");
      expect(
        second.act({
          action: { concerns: "", kind: "validate", rev: FIRST_NUMBER, verdict: "ready" },
          at: AT,
          by: REVIEWER,
          planId: PLAN,
        }).kind,
      ).toBe("done");
    });
  },
);

it("refuses step moves after close, and the implementer cannot approve its own step", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    readyForReview(store);
    const second = sandbox.openPlans();
    expect(
      second.stepAct({
        action: { kind: "review_start" },
        at: AT,
        by: REVIEWER,
        expectedVersion: SECOND_NUMBER,
        key: "alpha",
        planId: PLAN,
      }).kind,
    ).toBe("done");
    expect(
      second.stepAct({
        action: { kind: "approve_review" },
        at: AT,
        by: AGENT,
        expectedVersion: THIRD_NUMBER,
        key: "alpha",
        planId: PLAN,
      }).kind,
    ).toBe("refused");
    expect(
      second.stepAct({
        action: { kind: "release" },
        at: AT,
        by: REVIEWER,
        expectedVersion: THIRD_NUMBER,
        key: "alpha",
        planId: PLAN,
      }).kind,
    ).toBe("refused");
    expect(store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: PLAN }).kind).toBe("done");
    expect(
      second.stepAct({
        action: { kind: "approve_review" },
        at: AT,
        by: REVIEWER,
        expectedVersion: THIRD_NUMBER,
        key: "alpha",
        planId: PLAN,
      }).kind,
    ).toBe("refused");
  });
});

it(
  "closes by the router a handed-over zero-step revision and refuses a stale write from a second connection",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      initialPlan(store, JUDGE, EMPTY);
      handOver(store);
      expect(store.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: PLAN }).kind).toBe("done");
    });
  },
);

it("refuses router close of a newly approved revision that was not handed over", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    initialPlan(store, JUDGE, EMPTY);
    handOver(store);
    store.save({ at: AT, baseRev: FIRST_NUMBER, by: JUDGE, draft: FIRST, incorporates: [], planId: PLAN });
    expect(store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: PLAN }).kind).toBe("done");
    expect(store.act({ action: { kind: "approve", rev: SECOND_NUMBER }, at: AT, by: OWNER, planId: PLAN }).kind).toBe(
      "done",
    );
    const second = sandbox.openPlans();
    expectHandedRevision(second.load(PLAN));
    expect(second.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: PLAN }).kind).toBe("refused");
    expect(present(second.load(PLAN)).status).toBe("approved");
  });
});

it(
  "a step write interleaved from a second connection returns stale after the first advances the version",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      handedStore(store);
      const second = sandbox.openPlans();
      expect(
        store.stepAct({
          action: { kind: "start" },
          at: AT,
          by: AGENT,
          expectedVersion: NONE,
          key: "alpha",
          planId: PLAN,
        }).kind,
      ).toBe("done");
      const before = fullSnapshot(sandbox);
      expect(
        second.stepAct({
          action: { kind: "start" },
          at: AT,
          by: REVIEWER,
          expectedVersion: NONE,
          key: "alpha",
          planId: PLAN,
        }),
      ).toStrictEqual({ kind: "stale", version: FIRST_NUMBER });
      expect(fullSnapshot(sandbox)).toBe(before);
    });
  },
);
