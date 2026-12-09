import { AT, CARD, OWNER, PLAN } from "./sqlite-plan-store-fixture.ts";
import { RUN, TOKEN, WORK, claim, finishClean, workId, workInput } from "./work-runs-fixture.ts";
import { expect, it } from "vitest";
import { withPlanStore } from "./sqlite-plan-store-sandbox.ts";

const REPLAYED = workId("work-replayed");
const TWO_ROWS = 2;

it(
  "remembers a coalesced request so a replay after the open work finished adds no row",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withPlanStore((sandbox) => {
      const store = sandbox.openPlans();
      store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
      store.enqueueWork(workInput({ requestedBy: "judge-session-original" }));
      const request = workInput({ id: REPLAYED, requestedBy: "judge-session-replayed" });
      expect(store.enqueueWork(request)).toMatchObject({ kind: "existing", work: { id: WORK } });
      claim(store, RUN, TOKEN);
      expect(finishClean(store, RUN)).toBe(true);
      expect(store.enqueueWork(request)).toMatchObject({ kind: "existing", work: { id: WORK, status: "finished" } });
      expect(store.listWork(PLAN).map((work) => work.id)).toStrictEqual([WORK]);
    });
  },
);

it("still queues work for a different request once the earlier work finished", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
    store.enqueueWork(workInput({ requestedBy: "judge-session-original" }));
    store.enqueueWork(workInput({ id: REPLAYED, requestedBy: "judge-session-replayed" }));
    claim(store, RUN, TOKEN);
    finishClean(store, RUN);
    const other = workInput({ id: workId("work-other"), requestedBy: "judge-session-other" });
    expect(store.enqueueWork(other).kind).toBe("queued");
    expect(store.listWork(PLAN)).toHaveLength(TWO_ROWS);
  });
});
