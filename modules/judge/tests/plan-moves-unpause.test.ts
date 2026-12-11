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
import type { PlanId, PlanStore } from "../../plans/index.ts";
import { expect, it } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { replayPlanMoves } from "../index.ts";

function noop(): void {
  Object.freeze({});
}

function replayUnpause(plans: Readonly<SqlitePlanStore>, at: string, sessionKey: string): void {
  replayPlanMoves({
    at,
    cardKey: CARD,
    linesBySeq: ownerLinesMap("@waiter retry"),
    moves: [{ kind: "unpause", to: ONE }],
    owner: { id: OWNER, login: (): string => "owner" },
    planId: PLAN,
    plans: {
      ...makePlansPort(plans, noop),
      liftPauses: (cardKey, stamp, liftKey) => plans.liftPauses(parseId(cardKey, isCardId), stamp, liftKey),
    },
    sessionKey,
  });
}

function seedHostPause(
  plans: PlanStore,
  options: { readonly at: string; readonly cardId: CardId; readonly planId: PlanId; readonly suffix: string },
): void {
  const workId = parseId(`work-unpause-${options.suffix}`, isWorkId);
  const runId = parseId(`run-unpause-${options.suffix}`, isRunId);
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: options.cardId, id: options.planId, repo: null });
  plans.enqueueWork({
    at: options.at,
    brief: null,
    executor: null,
    id: workId,
    planId: options.planId,
    requestedBy: `judge-${options.suffix}`,
    resumeFrom: null,
    rev: ZERO,
    role: "planner",
    stepKey: null,
  });
  plans.claimNextWork({ at: options.at, maxRuns: ONE, runId, token: `tok-${options.suffix}` });
  plans.finishRunAndPause({
    at: options.at,
    concern: "pi not found",
    outcome: "failed",
    pause: { key: "host", reason: "pi not found", scope: "host" },
    runId,
  });
}

it("unpause replay lifts active pauses and wakes the dispatcher", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    seedHostPause(plans, { at: "2026-12-08T00:01:00.000Z", cardId: CARD, planId: PLAN, suffix: "1" });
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
        liftPauses: (cardKey, at, liftKey) => plans.liftPauses(parseId(cardKey, isCardId), at, liftKey),
      },
      sessionKey: "judgesession-unpause-1",
    });
    expect(plans.listActivePauses(CARD)).toStrictEqual([]);
    expect(wakes).toBe(ONE);
  });
});

it(
  "replaying the same unpause decision does not lift a newer host pause, while a fresh owner decision does",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withStores((_kitchen, plans) => {
      seedHostPause(plans, { at: "2026-12-08T00:01:00.000Z", cardId: CARD, planId: PLAN, suffix: "first" });
      replayUnpause(plans, "2026-12-08T00:02:00.000Z", "judgesession-unpause-same");
      expect(plans.listActivePauses()).toStrictEqual([]);

      seedHostPause(plans, {
        at: "2026-12-08T00:03:00.000Z",
        cardId: parseId("card-unpause-other", isCardId),
        planId: parseId("plan-unpause-other", isPlanId),
        suffix: "second",
      });
      const activeBeforeReplay = plans.listActivePauses();
      expect(activeBeforeReplay).toHaveLength(ONE);

      replayUnpause(plans, "2026-12-08T00:04:00.000Z", "judgesession-unpause-same");
      expect(plans.listActivePauses()).toStrictEqual(activeBeforeReplay);

      replayUnpause(plans, "2026-12-08T00:05:00.000Z", "judgesession-unpause-fresh");
      expect(plans.listActivePauses()).toStrictEqual([]);
    });
  },
);
