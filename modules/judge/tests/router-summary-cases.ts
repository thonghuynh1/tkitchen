import { closeWorld, makeWorld, postPing } from "./router-world.ts";
import type { JudgeSummary } from "../index.ts";
import { chatPoster } from "./chat-entries.ts";

const ZERO = 0;
const ONE = 1;
const HISTORY_COUNT = 120;
const BODY_CHARS = 1200;

function seedHistory(post: (text: string) => number, prefix: string, fill: string): void {
  for (let index = ONE; index <= HISTORY_COUNT; index += ONE) {
    post(`${prefix} ${String(index)} ${fill.repeat(BODY_CHARS)}`);
  }
}

function makeRetrySummaryFn(): { readonly attempts: () => number; readonly summaryFor: () => string | null } {
  let count = ZERO;
  return {
    attempts: (): number => count,
    summaryFor: (): string | null => {
      count += ONE;
      if (count === ONE) {
        return null;
      }
      return "summary up to newest prompt entry";
    },
  };
}

function secondPromptOf(inputs: readonly Readonly<{ readonly prompt: string }>[]): string {
  const second = inputs.at(ONE) ?? null;
  if (second === null) {
    return "";
  }
  return second.prompt;
}

async function drainRouter(start: () => Promise<void>, notify: () => void, idle: () => Promise<void>): Promise<void> {
  await start();
  notify();
  await idle();
}

async function runMissingSummaryRetry(): Promise<{
  readonly attempts: number;
  readonly inputCount: number;
  readonly retryMentionedSummary: boolean;
  readonly saved: JudgeSummary | null;
}> {
  const world = makeWorld();
  const retry = makeRetrySummaryFn();
  try {
    seedHistory(chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore }), "older", "x");
    world.runner.summaryFor = retry.summaryFor;
    await drainRouter(
      async () => world.router.start(),
      () => {
        postPing(world, "@waiter summarize this");
        world.router.notify();
      },
      async () => world.router.idle(),
    );
    return {
      attempts: retry.attempts(),
      inputCount: world.runner.inputs.length,
      retryMentionedSummary: secondPromptOf(world.runner.inputs).includes("did not carry a summary"),
      saved: world.kitchen.lastSummary(world.cardId),
    };
  } finally {
    closeWorld(world);
  }
}

async function waitForCall(calls: readonly number[]): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  if (calls.length === ZERO) {
    await Promise.resolve();
  }
}

interface HeldSnapshotStep {
  readonly calls: readonly number[];
  readonly holdAndPing: () => void;
  readonly postAndFinish: () => Promise<void>;
  readonly start: () => Promise<void>;
}

async function runHeldSnapshot(step: Readonly<HeldSnapshotStep>): Promise<void> {
  await step.start();
  step.holdAndPing();
  await waitForCall(step.calls);
  await step.postAndFinish();
}

async function runSummaryUptoPromptSnapshot(): Promise<JudgeSummary | null> {
  const world = makeWorld();
  const post = chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore });
  seedHistory(post, "history", "y");
  world.runner.summaryFor = (): string => "summary of 1..121";
  try {
    await runHeldSnapshot({
      calls: world.runner.calls,
      holdAndPing: (): void => {
        world.runner.holdRun();
        postPing(world, "@waiter question at 121");
        world.router.notify();
      },
      postAndFinish: async (): Promise<void> => {
        post("arrived while judge was running");
        world.runner.releaseRun();
        await world.router.idle();
      },
      start: async (): Promise<void> => world.router.start(),
    });
    return world.kitchen.lastSummary(world.cardId);
  } finally {
    closeWorld(world);
  }
}

export { runMissingSummaryRetry, runSummaryUptoPromptSnapshot };
