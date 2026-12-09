import {
  AT,
  CARD,
  FIRST_NUMBER,
  NONE,
  OWNER,
  PLAN,
  SECOND_NUMBER,
  planId,
  present,
} from "./sqlite-plan-store-fixture.ts";
import {
  RUN,
  TOKEN,
  WORK,
  claim,
  finishClean,
  firstOf,
  holdRows,
  rowByKey,
  runId,
  schemaRows,
  seedHold,
  seedV1Database,
  workId,
  workInput,
} from "./work-runs-fixture.ts";
import { expect, it } from "vitest";
import { plainRow, withPlanStore } from "./sqlite-plan-store-sandbox.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";
import type { SqlitePlanStore } from "../adapters.ts";
import type { WorkRole } from "../index.ts";

function opened(store: SqlitePlanStore): SqlitePlanStore {
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  return store;
}

function claimedStore(sandbox: Sandbox): SqlitePlanStore {
  const store = opened(sandbox.openPlans());
  store.enqueueWork(workInput());
  claim(store, RUN, TOKEN);
  return store;
}

function expectUpgraded(sandbox: Sandbox, store: SqlitePlanStore): void {
  expect(present(store.load(PLAN)).id).toBe(PLAN);
  expect(schemaRows(sandbox)).toStrictEqual([{ version: SECOND_NUMBER }]);
  expect(sandbox.rows("PRAGMA user_version").map((row) => plainRow(row))).toStrictEqual([{ user_version: NONE }]);
}

function expectExistingWork(store: SqlitePlanStore): void {
  const again = store.enqueueWork(workInput({ id: workId("work-0002") }));
  expect(again.kind).toBe("existing");
  expect(store.listWork(PLAN).map((work) => work.id)).toStrictEqual([WORK]);
  expect(store.enqueueWork(workInput()).kind).toBe("existing");
  expect(store.listWork(PLAN)).toHaveLength(FIRST_NUMBER);
}

function expectResumeRefused(store: SqlitePlanStore, role: WorkRole): void {
  const refused = store.enqueueWork(
    workInput({ id: workId(`work-${role}`), resumeFrom: "old-session", rev: SECOND_NUMBER, role, stepKey: null }),
  );
  expect(refused.kind).toBe("refused");
}

function expectRaceOutcome(sandbox: Sandbox, first: SqlitePlanStore): void {
  const second = sandbox.openPlans();
  first.enqueueWork(workInput());
  const kinds = [claim(first, RUN, TOKEN).kind, claim(second, runId("run-0002"), "run-token-0002").kind].toSorted();
  expect(kinds).toStrictEqual(["claimed", "none"]);
  expect(first.listRuns(PLAN)).toHaveLength(FIRST_NUMBER);
}

function expectRunCap(store: SqlitePlanStore): void {
  store.enqueueWork(workInput({ id: workId("work-0009"), rev: SECOND_NUMBER, role: "planner", stepKey: null }));
  expect(
    store.claimNextWork({ at: AT, maxRuns: FIRST_NUMBER, runId: runId("run-0003"), token: "run-token-0003" }).kind,
  ).toBe("full");
  expect(
    store.claimNextWork({ at: AT, maxRuns: SECOND_NUMBER, runId: runId("run-0003"), token: "run-token-0003" }).kind,
  ).toBe("claimed");
}

function expectTokenAccepted(store: SqlitePlanStore): void {
  expect(store.authenticateRunToken({ planId: PLAN, token: TOKEN }).kind).toBe("ok");
  expect(store.authenticateRunToken({ planId: PLAN, role: "implementer", stepKey: "alpha", token: TOKEN }).kind).toBe(
    "ok",
  );
  expect(store.authenticateRunToken({ planId: PLAN, token: "unknown-token" }).kind).toBe("unauthorized");
}

function expectTokenForbidden(store: SqlitePlanStore): void {
  expect(store.authenticateRunToken({ planId: planId("plan-9999"), token: TOKEN }).kind).toBe("forbidden");
  expect(store.authenticateRunToken({ planId: PLAN, role: "reviewer", token: TOKEN }).kind).toBe("forbidden");
  expect(store.authenticateRunToken({ planId: PLAN, stepKey: "beta", token: TOKEN }).kind).toBe("forbidden");
}

function expectHoldsReleased(sandbox: Sandbox, store: SqlitePlanStore): void {
  const rows = holdRows(sandbox);
  expect(rowByKey(rows, "alpha")).toMatchObject({ session: null, status: "pending" });
  expect(rowByKey(rows, "beta")).toMatchObject({ review_session: null });
  expect(store.listWork(PLAN).map((work) => work.status)).toStrictEqual(["finished"]);
  expect(store.listRuns(PLAN).map((run) => run.outcome)).toStrictEqual(["clean"]);
}

function expectOrphaned(store: SqlitePlanStore): void {
  const failed = store.failOrphanedRuns(AT);
  expect(failed.map((run) => run.id)).toStrictEqual([RUN]);
  expect(failed.map((run) => run.status)).toStrictEqual(["failed"]);
  expect(failed.map((run) => run.outcome)).toStrictEqual(["failed"]);
}

function expectOrphanEffects(sandbox: Sandbox, store: SqlitePlanStore): void {
  expect(store.authenticateRunToken({ planId: PLAN, token: TOKEN }).kind).toBe("unauthorized");
  expect(firstOf(holdRows(sandbox))).toMatchObject({ session: null, status: "pending" });
  expect(store.listWork(PLAN).map((work) => work.status)).toStrictEqual(["failed"]);
}

function expectTriggerStamped(sandbox: Sandbox, store: SqlitePlanStore): void {
  expect(store.listRuns(PLAN).map((run) => run.triggerEmittedAt)).toStrictEqual([AT]);
  expect(store.listRuns(PLAN).map((run) => run.concern)).toStrictEqual(["watch it"]);
  expect(JSON.stringify(store.listRuns(PLAN))).not.toContain("token_hash");
  const raw = sandbox.rows("SELECT token_hash FROM plan_run");
  expect(String(firstOf(raw)["token_hash"])).not.toBe(TOKEN);
}

it(
  "upgrades a v1 database to v2 without losing the plan row or touching user_version",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      seedV1Database(sandbox);
      expectUpgraded(sandbox, sandbox.openPlans());
      const second = sandbox.openPlans();
      expect(present(second.load(PLAN)).id).toBe(PLAN);
      expect(schemaRows(sandbox)).toStrictEqual([{ version: SECOND_NUMBER }]);
    });
  },
);

it("enqueueWork is idempotent on the open tuple and on the same id", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = opened(sandbox.openPlans());
    expect(store.enqueueWork(workInput()).kind).toBe("queued");
    expectExistingWork(store);
  });
});

it("enqueueWork refuses resumeFrom for verifier and reviewer but allows planner", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = opened(sandbox.openPlans());
    expectResumeRefused(store, "verifier");
    expectResumeRefused(store, "reviewer");
    const allowed = store.enqueueWork(
      workInput({
        id: workId("work-planner"),
        resumeFrom: "old-session",
        rev: SECOND_NUMBER,
        role: "planner",
        stepKey: null,
      }),
    );
    expect(allowed.kind).toBe("queued");
    expect(store.listWork(PLAN)).toHaveLength(FIRST_NUMBER);
  });
});

it(
  "two stores racing on one requested row claim exactly one run, and maxRuns caps the rest",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const first = opened(sandbox.openPlans());
      expectRaceOutcome(sandbox, first);
      expectRunCap(first);
    });
  },
);

it("authenticateRunToken enforces active status and plan, role and step scope", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox);
    expectTokenAccepted(store);
    expectTokenForbidden(store);
    expect(finishClean(store, RUN)).toBe(true);
    expect(store.authenticateRunToken({ planId: PLAN, token: TOKEN }).kind).toBe("unauthorized");
    expect(finishClean(store, RUN)).toBe(false);
  });
});

it("finishRun releases step holds held by run id and by session file", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox);
    expect(store.startRun(RUN, { at: AT, handle: "123", sessionFile: "sess-file-1" })).toBe(true);
    expect(store.startRun(RUN, { at: AT, handle: "123", sessionFile: "sess-file-1" })).toBe(false);
    seedHold(sandbox, "alpha", { reviewSession: null, session: "run-0001" });
    seedHold(sandbox, "beta", { reviewSession: "sess-file-1", session: null });
    expect(finishClean(store, RUN)).toBe(true);
    expectHoldsReleased(sandbox, store);
  });
});

it("failOrphanedRuns fails active runs, revokes tokens and releases holds", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox);
    seedHold(sandbox, "alpha", { reviewSession: null, session: "run-0001" });
    expectOrphaned(store);
    expectOrphanEffects(sandbox, store);
    expect(store.failOrphanedRuns(AT)).toHaveLength(NONE);
  });
});

it("markTriggerEmitted fires exactly once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox);
    store.finishRun({ at: AT, concern: "watch it", outcome: "concern", runId: RUN });
    expect(store.markTriggerEmitted(RUN, AT)).toBe(true);
    expect(store.markTriggerEmitted(RUN, AT)).toBe(false);
    expect(store.markTriggerEmitted(runId("run-9999"), AT)).toBe(false);
    expectTriggerStamped(sandbox, store);
  });
});
