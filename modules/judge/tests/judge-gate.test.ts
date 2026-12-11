import {
  PAST_EXPIRY_MS,
  TEN,
  ZERO,
  runBudgetExhaustion,
  runCardIsolation,
  runExpiredAndArchived,
  runToolSchemasAndWrapping,
} from "./judge-gate-helpers.ts";
import { closeWorld, makeWorld, postPing } from "./router-world.ts";
import { expect, it } from "vitest";
import type { PingAnswerRow } from "../../triggers/index.ts";
import { runPlanReplacedDuringCommitBackoff } from "./judge-gate-backoff.ts";
import { runPlanReplacedDuringSession } from "./judge-gate-plan.ts";

async function waitForCall(calls: readonly number[]): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  if (calls.length === ZERO) {
    await Promise.resolve();
  }
}

interface HeldSessionStep {
  readonly calls: readonly number[];
  readonly onRelease: () => Promise<void>;
  readonly onStarted: () => void;
  readonly start: () => Promise<void>;
}

async function runHeldSessionThenExpire(step: Readonly<HeldSessionStep>): Promise<void> {
  await step.start();
  step.onStarted();
  await waitForCall(step.calls);
  await step.onRelease();
}

async function runDecideAfterExpiry(): Promise<{
  readonly answers: readonly PingAnswerRow[];
  readonly waiterCount: number;
}> {
  const world = makeWorld();
  try {
    await runHeldSessionThenExpire({
      calls: world.runner.calls,
      onRelease: async (): Promise<void> => {
        world.clock.advance(PAST_EXPIRY_MS * TEN);
        world.runner.releaseRun();
        await world.router.idle();
      },
      onStarted: (): void => {
        world.runner.holdRun();
        postPing(world, "@waiter check expiry");
        world.router.notify();
      },
      start: async (): Promise<void> => world.router.start(),
    });
    return {
      answers: world.judge.pingAnswers(),
      waiterCount: world.chatStore
        .listEntriesAfter(world.cardId, ZERO)
        .filter((entry: Readonly<{ readonly authorLogin: string }>): boolean => entry.authorLogin === "waiter").length,
    };
  } finally {
    closeWorld(world);
  }
}

it("read and search return only the grant's card", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(runCardIsolation()).toStrictEqual({
    read: ["secret-alpha on card one"],
    searched: ["secret-alpha on card one"],
  });
});

it(
  "pages ≤ 8k, meter counts prompt + tool output, and after 60k total refuses with 'chat budget used up'",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const outcome = runBudgetExhaustion();
    expect([
      outcome.allPagesWithin8k,
      outcome.neverOver60k,
      outcome.refusedText.includes("chat budget used up"),
    ]).toStrictEqual([true, true, true]);
  },
);

it(
  "read and search results are wrapped as untrusted data and tool schemas have no card field",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await expect(runToolSchemasAndWrapping()).resolves.toStrictEqual({
      names: ["decide", "chat_read", "chat_search"],
      noCardFields: true,
      readWrapped: true,
      searchWrapped: true,
    });
  },
);

it("expired grant refused and archived card refused", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(runExpiredAndArchived()).toStrictEqual({
    archivedRead: { refused: "the card is not available" },
    archivedSearch: { refused: "the card is not available" },
    expiredRead: { refused: "the judge grant has expired" },
    expiredSearch: { refused: "the judge grant has expired" },
  });
});

it("decide after expiry refused at commit", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const outcome = await runDecideAfterExpiry();
  expect(outcome.waiterCount).toBe(ZERO);
  expect(outcome.answers).toMatchObject([{ reason: "waiter timed out", state: "not_answered" }]);
});

it("decide refused when the card's plan is replaced during the session", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await expect(runPlanReplacedDuringSession()).resolves.toStrictEqual({
    checkDecideRefused: true,
    planBWorkCount: ZERO,
    waiterCount: ZERO,
  });
});

it("decide refused when the card's plan is replaced during commit backoff", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await expect(runPlanReplacedDuringCommitBackoff()).resolves.toStrictEqual({
    appliedSessions: ZERO,
    checkDecideAllowedBeforeLock: true,
    checkDecideRefusedAfterSwap: true,
    planBWorkCount: ZERO,
    waiterCount: ZERO,
  });
});
