import {
  AT,
  CARD,
  ENTRY,
  ONE,
  OWNER,
  PLAN,
  ZERO,
  crashFirstOpenPort,
  firstResumeFrom,
  makePlansPort,
  makeRouterHarness,
  ownerLinesMap,
  parseId,
  planStatusOf,
  runToIdle,
  seedDispatcherHandback,
  seedPing,
  withStores,
} from "./plan-moves-outbox-helpers.ts";
import { SUMMARY_REPLAY_CASES, runCrashSummaryReplay } from "./plan-moves-outbox-summary.ts";
import {
  THREE,
  escalationReplayInput,
  mustOpenPlan,
  planDecisionsOf,
  seedThreeBlockedRevisions,
} from "./plan-moves-outbox-escalation.ts";
import { expect, it } from "vitest";
import { judgePlanId, replayPlanMoves, validateMoves } from "../index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { makeRealChatHarness } from "./plan-moves-outbox-chat.ts";

const MIN_REPLAY_WAKES = 2;
const DRAFT_TOKENS = 42;
const RETRY_TOKENS = 12;
const MISSING_QUESTION = 99;

it("validates judge plan moves via checkMoves and rejects illegal ones", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    const state = plans.loadState(PLAN);
    expect(state).not.toBeNull();
    expect([
      validateMoves(
        [
          { kind: "reply", text: "Starting a plan draft.", to: ONE },
          { brief: "Draft the slice 5 plan", kind: "plan" },
        ],
        [ONE],
        state,
      ),
      validateMoves([{ kind: "reply", text: "Revising.", to: ONE }, { kind: "revise" }], [ONE], state).ok,
      validateMoves([{ kind: "reply", text: "Planning.", to: ONE }, { kind: "plan" }], [ONE], null).ok,
    ]).toStrictEqual([{ ok: true }, false, false]);
  });
});

it(
  "replays committed plan moves idempotently after a crash between commit and replay",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withStores(async (kitchen, plans) => {
      seedPing(kitchen);
      const harness = makeRouterHarness(kitchen, plans, {
        chatEntries: [
          { at: AT, authorLogin: "owner", entryId: ENTRY, replyToId: null, seq: ONE, text: "@waiter draft a plan" },
        ],
        crashFirstPost: true,
        moves: [
          { kind: "reply", text: "Drafting plan now.", to: ONE },
          { brief: "Write plan rev 1", kind: "plan" },
        ],
        tokens: DRAFT_TOKENS,
      });
      await expect(runToIdle(harness)).rejects.toThrow(ProcessCrash);
      expect([
        kitchen.unpostedSessions().length,
        plans.listWork(PLAN).length,
        harness.postedReplies.size,
      ]).toStrictEqual([ONE, ONE, ZERO]);
      await runToIdle(harness);
      expect([
        kitchen.unpostedSessions().length,
        plans.listWork(PLAN).map((item) => item.role),
        harness.postedReplies.size,
        harness.wakeCount() >= MIN_REPLAY_WAKES,
      ]).toStrictEqual([ZERO, ["planner"], ONE, true]);
    });
  },
);

it("handles a dispatcher trigger handed to the judge without chat pings", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores(async (kitchen, plans) => {
    seedDispatcherHandback(kitchen);
    const harness = makeRouterHarness(kitchen, plans, {
      chatEntries: [],
      crashFirstPost: false,
      moves: [
        { kind: "reply", text: "Retrying planner after concern.", to: ZERO },
        { brief: "Clarify scope and retry", kind: "plan" },
      ],
      tokens: RETRY_TOKENS,
    });
    await runToIdle(harness);
    expect([
      plans.listWork(PLAN).length,
      harness.postedReplies.size,
      harness.wakeCount(),
      kitchen.listDispositions({ consumer: "judge" }).length,
      kitchen.eligibleDispatcherTriggers().length,
    ]).toStrictEqual([ONE, ONE, ONE, ONE, ZERO]);
  });
});

it(
  "plan on a card with no plan opens one and queues one planner row; replaying the same session opens nothing more",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withStores(
      async (kitchen, plans) => {
        seedPing(kitchen);
        const harness = makeRouterHarness(kitchen, plans, {
          chatEntries: [
            {
              at: AT,
              authorId: OWNER,
              authorLogin: "owner",
              entryId: ENTRY,
              replyToId: null,
              seq: ONE,
              text: "@waiter plan a feature",
            },
          ],
          crashFirstPost: true,
          moves: [
            { kind: "reply", text: "Opening a plan.", to: ONE },
            { brief: "Plan the feature", kind: "plan", to: ONE },
          ],
          tokens: DRAFT_TOKENS,
        });
        await expect(runToIdle(harness)).rejects.toThrow(ProcessCrash);
        const openedAfterCrash = mustOpenPlan(plans);
        await runToIdle(harness);
        const openedAfterReplay = mustOpenPlan(plans);
        expect([
          openedAfterReplay,
          plans.listWork(openedAfterReplay).map((item) => item.role),
          kitchen.unpostedSessions().length,
        ]).toStrictEqual([openedAfterCrash, ["planner"], ZERO]);
      },
      { openPlan: false },
    );
  },
);

it("replay after the stored plan closed writes nothing", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    plans.act({ action: { kind: "close" }, at: AT, by: { id: OWNER, kind: "owner" }, planId: PLAN });
    const replacement = parseId("plan-outbox-0002", isPlanId);
    plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: replacement, repo: null });
    let wakes = ZERO;
    replayPlanMoves({
      at: AT,
      cardKey: CARD,
      moves: [{ brief: "Late work", kind: "plan" }],
      owner: { id: OWNER, login: (): string => "owner" },
      planId: PLAN,
      plans: makePlansPort(plans, () => {
        wakes += ONE;
      }),
      sessionKey: "judgesession-stale",
    });
    expect([plans.listWork(PLAN), plans.listWork(replacement), wakes]).toStrictEqual([[], [], ZERO]);
  });
});

it("an answer the store refuses is recorded as a waiter escalation, not dropped", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    const chatHarness = makeRealChatHarness("@waiter answer yes");
    const realPlan = parseId("plan-outbox-chat1", isPlanId);
    plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: chatHarness.cardId, id: realPlan, repo: null });
    let wakes = ZERO;
    try {
      replayPlanMoves({
        at: AT,
        cardKey: chatHarness.cardId,
        linesBySeq: chatHarness.linesBySeq,
        moves: [{ answer: "yes", kind: "answer", number: MISSING_QUESTION, to: ONE }],
        owner: { id: OWNER, login: (): string => "owner" },
        planId: realPlan,
        plans: makePlansPort(plans, () => {
          wakes += ONE;
        }),
        replies: chatHarness.replies,
        sessionKey: "judgesession-answer-refused",
      });
      const persisted = chatHarness.waiterTexts();
      expect([persisted.length, wakes]).toStrictEqual([ONE, ZERO]);
      expect(persisted[ZERO]).toContain(`question ${String(MISSING_QUESTION)}`);
    } finally {
      chatHarness.close();
    }
  });
});

it("crash between close and open: replay opens the new plan once", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    const sessionKey = "judgesession-replan-crash";
    const replayInput = {
      at: AT,
      cardKey: CARD,
      linesBySeq: ownerLinesMap("@waiter replan this"),
      moves: [{ brief: "Fresh plan", kind: "replan" as const, to: ONE }],
      owner: { id: OWNER, login: (): string => "owner" },
      planId: PLAN,
      plans: crashFirstOpenPort(plans),
      sessionKey,
    };
    expect(() => {
      replayPlanMoves(replayInput);
    }).toThrow(ProcessCrash);
    expect([planStatusOf(plans, PLAN), plans.openPlanFor(CARD)]).toStrictEqual(["closed", null]);

    replayPlanMoves(replayInput);
    const reopenedId = mustOpenPlan(plans);
    const workAfterFirst = plans.listWork(reopenedId);
    replayPlanMoves(replayInput);
    expect([
      reopenedId,
      workAfterFirst.length,
      firstResumeFrom(plans, reopenedId),
      mustOpenPlan(plans),
      plans.listWork(reopenedId).length,
    ]).toStrictEqual([judgePlanId(sessionKey), ONE, null, reopenedId, ONE]);
  });
});

it("stale replan after independent owner close opens nothing and queues no work", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    plans.act({ action: { kind: "close" }, at: AT, by: { id: OWNER, kind: "owner" }, planId: PLAN });
    let wakes = ZERO;
    const sessionKey = "judgesession-stale-replan";
    replayPlanMoves({
      at: AT,
      cardKey: CARD,
      linesBySeq: ownerLinesMap("@waiter replan this"),
      moves: [{ brief: "Stale replan", kind: "replan", to: ONE }],
      owner: { id: OWNER, login: (): string => "owner" },
      planId: PLAN,
      plans: makePlansPort(plans, () => {
        wakes += ONE;
      }),
      sessionKey,
    });
    expect([
      planStatusOf(plans, PLAN),
      plans.openPlanFor(CARD),
      plans.load(judgePlanId(sessionKey)),
      plans.listWork(PLAN),
      wakes,
    ]).toStrictEqual(["closed", null, null, [], ZERO]);
  });
});

it("replay after the escalation decision is written does not write it twice", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    seedThreeBlockedRevisions(plans);
    const replayInput = escalationReplayInput(plans);
    replayPlanMoves(replayInput);
    const decisionsAfterFirst = planDecisionsOf(plans);
    replayPlanMoves(replayInput);
    expect([
      decisionsAfterFirst.length,
      decisionsAfterFirst[ZERO],
      planDecisionsOf(plans),
      plans.listWork(PLAN).length,
    ]).toStrictEqual([
      ONE,
      expect.objectContaining({ kind: "decide_escalation", reason: "revise", rev: THREE }),
      decisionsAfterFirst,
      ONE,
    ]);
  });
});

it.each(SUMMARY_REPLAY_CASES)("$name", { timeout: 10_000 }, async (row) => {
  expect.hasAssertions();
  await expect(runCrashSummaryReplay(row.summary)).resolves.toStrictEqual(row.expected);
});
