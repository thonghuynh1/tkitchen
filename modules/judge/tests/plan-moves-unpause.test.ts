import {
  AT,
  CARD,
  ONE,
  OWNER,
  PLAN,
  ZERO,
  makePlansPort,
  ownerLinesMap,
  parseId,
  withStores,
} from "./plan-moves-outbox-helpers.ts";
import { expect, it } from "vitest";
import { isRunId, isWorkId } from "../../plans/index.ts";
import type { PlanStore } from "../../plans/index.ts";
import { isCardId } from "../../cards/index.ts";
import { replayPlanMoves } from "../index.ts";

function seedHostPause(plans: PlanStore): void {
  const workId = parseId("work-unpause-1", isWorkId);
  const runId = parseId("run-unpause-1", isRunId);
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: PLAN, repo: null });
  plans.enqueueWork({
    at: AT,
    brief: null,
    executor: null,
    id: workId,
    planId: PLAN,
    requestedBy: "judge-1",
    resumeFrom: null,
    rev: ZERO,
    role: "planner",
    stepKey: null,
  });
  plans.claimNextWork({ at: AT, maxRuns: ONE, runId, token: "tok-1" });
  plans.finishRunAndPause({
    at: "2026-12-08T00:01:00.000Z",
    concern: "pi not found",
    outcome: "failed",
    pause: { key: "host", reason: "pi not found", scope: "host" },
    runId,
  });
}

it("unpause replay lifts active pauses and wakes the dispatcher", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    seedHostPause(plans);
    let wakes = ZERO;
    replayPlanMoves({
      at: "2026-12-08T00:02:00.000Z",
      cardKey: CARD,
      linesBySeq: ownerLinesMap("@waiter retry"),
      moves: [{ kind: "unpause", to: ONE }],
      owner: { id: OWNER, login: (): string => "owner" },
      planId: PLAN,
      plans: {
        ...makePlansPort(plans, () => {
          wakes += ONE;
        }),
        liftPauses: (cardKey, at) => plans.liftPauses(parseId(cardKey, isCardId), at),
      },
      sessionKey: "judgesession-unpause-1",
    });
    expect(plans.listActivePauses(CARD)).toStrictEqual([]);
    expect(wakes).toBe(ONE);
  });
});
