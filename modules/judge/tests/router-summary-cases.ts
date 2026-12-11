import { JUDGE_TOOL_NAMES, PiJudgeRunner } from "../adapters.ts";
import type { JudgeSessionFactory, JudgeSessionRequest } from "../adapters.ts";
import { closeWorld, makeWorld, postPing } from "./router-world.ts";
import type { JudgeSummary } from "../index.ts";
import { chatPoster } from "./chat-entries.ts";

const ZERO = 0;
const ONE = 1;
const HISTORY_COUNT = 120;
const BODY_CHARS = 1200;
const WIDE_BODY_CHARS = 3500;
const CONTEXT_40K = 40_000;
const TOKENS_USED = 50;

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

interface PiRetryOutcome {
  readonly answerStatus: string | null;
  readonly retryMentionedSummary: boolean;
  readonly saved: JudgeSummary | null;
  readonly sessionsOpened: number;
}

function noop(): void {
  Math.max(ZERO);
}

function summaryForAttempt(attempt: number): string | null {
  if (attempt === ONE) {
    return null;
  }
  return "pi summary up to newest prompt entry";
}

function attemptNumber(ephemeral: boolean, onNonEphemeral: () => number): number {
  if (ephemeral) {
    return ZERO;
  }
  return onNonEphemeral();
}

function makePiRetrySessionFactory(
  pingSeq: number,
  recordPrompt: (text: string) => void,
  onNonEphemeral: () => number,
): JudgeSessionFactory {
  return async (request: Readonly<JudgeSessionRequest>) => {
    await Promise.resolve();
    const attempt = attemptNumber(request.ephemeral, onNonEphemeral);
    return {
      abort: noop,
      activeToolNames: (): string[] => [...JUDGE_TOOL_NAMES],
      contextWindow: CONTEXT_40K,
      dispose: noop,
      failureDetail: (): string | null => null,
      prompt: async (text: string): Promise<void> => {
        await Promise.resolve();
        recordPrompt(text);
        request.decide([{ kind: "reply", text: "answered", to: pingSeq }], summaryForAttempt(attempt));
      },
      sessionFile: `pi-session-${String(attempt)}.jsonl`,
      tokens: TOKENS_USED,
      waitForIdle: async (): Promise<void> => {
        await Promise.resolve();
      },
    };
  };
}

function makePiRetryRunner(
  kitchenHome: string,
  pingSeq: number,
): {
  readonly prompts: string[];
  readonly runner: PiJudgeRunner;
  readonly sessionsOpened: () => number;
} {
  let sessionsOpened = ZERO;
  const prompts: string[] = [];
  const runner = new PiJudgeRunner({
    kitchenHome,
    modelId: "test/small-40k",
    sessionFactory: makePiRetrySessionFactory(
      pingSeq,
      (text: string): void => {
        prompts.push(text);
      },
      (): number => {
        sessionsOpened += ONE;
        return sessionsOpened;
      },
    ),
  });
  return {
    prompts,
    runner,
    sessionsOpened: (): number => sessionsOpened,
  };
}

function seedWideHistory(post: (text: string) => number): void {
  for (let index = ONE; index <= HISTORY_COUNT; index += ONE) {
    post(`wide ${String(index)} ${"w".repeat(WIDE_BODY_CHARS)}`);
  }
}

function labelStatusOf(label: Readonly<{ readonly status: string }> | null): string | null {
  if (label === null) {
    return null;
  }
  return label.status;
}

async function runPiMissingSummaryRetry(): Promise<PiRetryOutcome> {
  const world = makeWorld();
  seedWideHistory(chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore }));
  const pingEntryId = postPing(world, "@waiter summarize with pi");
  const pi = makePiRetryRunner(world.dir, HISTORY_COUNT + ONE);
  const router = world.makeRouter({ runner: pi.runner });
  try {
    await drainRouter(
      async () => router.start(),
      () => {
        router.notify();
      },
      async () => router.idle(),
    );
    return {
      answerStatus: labelStatusOf(world.chatStore.waiterLabel(pingEntryId)),
      retryMentionedSummary: pi.prompts.some((text) => text.includes("did not carry a summary")),
      saved: world.kitchen.lastSummary(world.cardId),
      sessionsOpened: pi.sessionsOpened(),
    };
  } finally {
    closeWorld(world);
  }
}

export { runMissingSummaryRetry, runPiMissingSummaryRetry, runSummaryUptoPromptSnapshot };
