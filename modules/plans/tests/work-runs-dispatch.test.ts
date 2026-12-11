import { AT, CARD, OWNER, PLAN, cardId, planId } from "./sqlite-plan-store-fixture.ts";
import { RUN, TOKEN, claim, finishClean, runId, workId, workInput } from "./work-runs-fixture.ts";
import { expect, it } from "vitest";
import { SqlitePlanStore } from "../adapters.ts";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

const FIRST = 0;
const ONE = 1;
const HANDLE = "4242";

function claimedStore(store: SqlitePlanStore): SqlitePlanStore {
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  store.enqueueWork(workInput());
  claim(store, RUN, TOKEN);
  return store;
}

function seedPausedCardAndOpenCard(store: SqlitePlanStore): ReturnType<typeof planId> {
  const cardB = cardId("card-0002");
  const planB = planId("plan-0002");
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  store.open({ at: AT, by: OWNER, cardId: cardB, id: planB, repo: null });
  store.enqueueWork(workInput({ id: workId("work-a-1"), planId: PLAN, stepKey: "a1" }));
  claim(store, RUN, TOKEN);
  store.finishRunAndPause({
    at: "2026-12-08T00:01:00.000Z",
    concern: "3 failures",
    outcome: "failed",
    pause: { key: CARD, reason: "3 failed runs in a row", scope: "card" },
    runId: RUN,
  });
  store.enqueueWork(workInput({ id: workId("work-a-2"), planId: PLAN, stepKey: "a2" }));
  store.enqueueWork(workInput({ id: workId("work-b-1"), planId: planB, stepKey: "b1" }));
  return planB;
}

function openFaultyStore(dbPath: string, shouldFail: () => boolean): SqlitePlanStore {
  return new SqlitePlanStore(dbPath, {
    at: (point): void => {
      if (point === "before-commit" && shouldFail()) {
        throw new Error("simulated crash before commit");
      }
    },
  });
}

it("lists active runs across plans and announces ended runs once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox.openPlans());
    expect(store.listActiveRuns().map((run) => run.id)).toStrictEqual([RUN]);
    expect(store.listRunsToAnnounce()).toStrictEqual([]);
    finishClean(store, RUN);
    expect(store.listActiveRuns()).toStrictEqual([]);
    expect(store.listRunsToAnnounce().map((run) => run.id)).toStrictEqual([RUN]);
    store.markTriggerEmitted(RUN, AT);
    expect(store.listRunsToAnnounce()).toStrictEqual([]);
  });
});

it("records a handle once and keeps it when the run moves to running", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox.openPlans());
    expect(store.recordRunHandle(RUN, HANDLE)).toBe(true);
    expect(store.recordRunHandle(RUN, "9999")).toBe(false);
    expect(store.startRun(RUN, { at: AT, handle: null, sessionFile: null })).toBe(true);
    expect(store.listRuns(PLAN)[FIRST]).toMatchObject({ handle: HANDLE, status: "running" });
  });
});

it("does not record a handle on a run that has ended or does not exist", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = claimedStore(sandbox.openPlans());
    finishClean(store, RUN);
    expect(store.recordRunHandle(RUN, HANDLE)).toBe(false);
    expect(store.recordRunHandle(runId("run-0404"), HANDLE)).toBe(false);
    const [firstRun] = store.listRuns(PLAN);
    expect(firstRun).toMatchObject({ handle: null });
    expect(workId("work-0001")).toBe("work-0001");
  });
});

it("claim skips paused cards inside the claim transaction", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    const planB = seedPausedCardAndOpenCard(store);
    const next = claim(store, runId("run-0002"), "token-2");
    expect(next).toMatchObject({ kind: "claimed", work: { planId: planB } });
    expect(claim(store, runId("run-0003"), "token-3")).toStrictEqual({ kind: "none" });
  });
});

const HOST_PAUSE = { key: "host", reason: "pi not found", scope: "host" as const };

function assertRollback(faulty: SqlitePlanStore, setFail: (flag: boolean) => void): void {
  setFail(true);
  expect(() =>
    faulty.finishRunAndPause({
      at: "2026-12-08T00:01:00.000Z",
      concern: "pi not found",
      outcome: "failed",
      pause: HOST_PAUSE,
      runId: RUN,
    }),
  ).toThrow("simulated crash before commit");
  setFail(false);
  expect(faulty.listActiveRuns().map((run) => run.id)).toStrictEqual([RUN]);
  expect(faulty.listActivePauses()).toStrictEqual([]);
}

function assertCommit(faulty: SqlitePlanStore): void {
  faulty.finishRunAndPause({
    at: "2026-12-08T00:02:00.000Z",
    concern: "pi not found",
    outcome: "failed",
    pause: HOST_PAUSE,
    runId: RUN,
  });
  expect(faulty.listActiveRuns()).toStrictEqual([]);
  expect(faulty.listActivePauses()).toHaveLength(ONE);
}

function runAtomicFinishPause(dbPath: string): void {
  let failNextCommit = false;
  const faulty = openFaultyStore(dbPath, () => failNextCommit);
  try {
    assertRollback(faulty, (flag) => {
      failNextCommit = flag;
    });
    assertCommit(faulty);
  } finally {
    faulty.close();
  }
}

it("finishRunAndPause writes both or neither", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    claimedStore(sandbox.openPlans());
    runAtomicFinishPause(sandbox.dbPath);
  });
});
