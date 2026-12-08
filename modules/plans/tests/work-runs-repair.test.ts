import { AT, CARD, FIRST_NUMBER, OWNER, PLAN } from "./sqlite-plan-store-fixture.ts";
import { RUN, TOKEN, claim, finishClean, firstOf, holdRows, workId, workInput } from "./work-runs-fixture.ts";
import { expect, it } from "vitest";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import type { SqlitePlanStore } from "../adapters.ts";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

function opened(store: SqlitePlanStore): SqlitePlanStore {
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  return store;
}

function seedReview(sandbox: Sandbox, reviewSession: string): void {
  const db = sandbox.databaseAt();
  try {
    db.prepare(
      "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes) VALUES (?, 'alpha', 'in_review', 'implementer-session', ?, 'https://example.test/pr/1', NULL)",
    ).run(PLAN, reviewSession);
  } finally {
    db.close();
  }
}

function reviewerStore(sandbox: Sandbox): SqlitePlanStore {
  const store = opened(sandbox.openPlans());
  store.enqueueWork(workInput({ role: "reviewer" }));
  claim(store, RUN, TOKEN);
  seedReview(sandbox, "run-0001");
  return store;
}

function expectReviewable(sandbox: Sandbox): void {
  expect(firstOf(holdRows(sandbox))).toMatchObject({
    review_session: null,
    session: "implementer-session",
    status: "ready_for_review",
  });
}

it(
  "enqueueWork returns the existing request when a finished one is replayed under a new id",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = opened(sandbox.openPlans());
      expect(store.enqueueWork(workInput()).kind).toBe("queued");
      claim(store, RUN, TOKEN);
      expect(finishClean(store, RUN)).toBe(true);
      const replay = store.enqueueWork(workInput({ id: workId("work-0002") }));
      expect(replay.kind).toBe("existing");
      expect(store.listWork(PLAN).map((work) => work.id)).toStrictEqual([workId("work-0001")]);
      expect(store.claimNextWork({ at: AT, maxRuns: FIRST_NUMBER, runId: RUN, token: "run-token-0002" }).kind).toBe(
        "none",
      );
    });
  },
);

it("finishRun hands an interrupted review back as ready_for_review", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = reviewerStore(sandbox);
    expect(finishClean(store, RUN)).toBe(true);
    expectReviewable(sandbox);
  });
});

it("failOrphanedRuns hands an interrupted review back as ready_for_review", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = reviewerStore(sandbox);
    expect(store.failOrphanedRuns(AT)).toHaveLength(FIRST_NUMBER);
    expectReviewable(sandbox);
  });
});

it("an explicit step check refuses a token that is not scoped to a step", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = opened(sandbox.openPlans());
    store.enqueueWork(workInput({ role: "verifier", stepKey: null }));
    claim(store, RUN, TOKEN);
    expect(store.authenticateRunToken({ planId: PLAN, role: "verifier", token: TOKEN }).kind).toBe("ok");
    expect(store.authenticateRunToken({ planId: PLAN, role: "verifier", stepKey: "alpha", token: TOKEN }).kind).toBe(
      "forbidden",
    );
  });
});
