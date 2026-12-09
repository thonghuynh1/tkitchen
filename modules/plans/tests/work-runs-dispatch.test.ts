import { AT, CARD, OWNER, PLAN } from "./sqlite-plan-store-fixture.ts";
import { RUN, TOKEN, claim, finishClean, runId, workId, workInput } from "./work-runs-fixture.ts";
import { expect, it } from "vitest";
import type { SqlitePlanStore } from "../adapters.ts";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

const FIRST = 0;
const HANDLE = "4242";

function claimedStore(store: SqlitePlanStore): SqlitePlanStore {
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  store.enqueueWork(workInput());
  claim(store, RUN, TOKEN);
  return store;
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
