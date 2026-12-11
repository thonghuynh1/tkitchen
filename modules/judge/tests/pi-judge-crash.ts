import type { JudgeSessionLike, JudgeSessionRequest } from "../adapters.ts";
import { verifyAbortWhileOpening, verifyCreatedSessionDisposedOnAbort } from "./pi-judge-open-abort.ts";
import { PiJudgeRunner } from "../adapters.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { expect } from "vitest";
import { judgeInput } from "./judge-input.ts";
import { withProviderExtHome } from "./fixtures/provider-ext-helper.mjs";

const EXT_CONTEXT_WINDOW = 128_000;

const SESSION_FILE = "fake/judge-session.jsonl";
const TOKENS = 42;
const CONTEXT_WINDOW = 100_000;
const PING_SEQ = 3;
const ONE_CALL = 1;
const MICROTASK_FLUSHES = 10;
const ZERO = 0;

const input = judgeInput;
const valid = [{ kind: "reply", text: "Done.", to: PING_SEQ }];

async function flushMicrotasks(remaining: number = MICROTASK_FLUSHES): Promise<void> {
  if (remaining <= ZERO) {
    return;
  }
  await Promise.resolve();
  await flushMicrotasks(remaining - ONE_CALL);
}

function makeSession(name: string, record: (entry: string) => void, prompt: () => Promise<void>): JudgeSessionLike {
  return {
    abort: (): void => {
      record(`${name}:abort`);
    },
    activeToolNames: (): string[] => ["decide", "chat_read", "chat_search"],
    contextWindow: CONTEXT_WINDOW,
    dispose: (): void => {
      record(`${name}:dispose`);
    },
    failureDetail: (): null => null,
    prompt: async (): Promise<void> => {
      await prompt();
    },
    sessionFile: SESSION_FILE,
    tokens: TOKENS,
    waitForIdle: async (): Promise<void> => {
      await Promise.resolve();
    },
  };
}

interface LateCrashGates {
  readonly throwCrash: () => never;
  readonly record: (entry: string) => void;
  readonly awaitFirstCrash: () => Promise<void>;
  readonly markSecondEntered: () => void;
  readonly awaitSecondFinish: () => Promise<void>;
}

function makeSessionFactory(
  gates: Readonly<LateCrashGates>,
): (request: Readonly<JudgeSessionRequest>) => Promise<JudgeSessionLike> {
  let factoryCalls = 0;
  return async (request: Readonly<JudgeSessionRequest>): Promise<JudgeSessionLike> => {
    factoryCalls += ONE_CALL;
    if (factoryCalls === ONE_CALL) {
      return makeSession("A", gates.record, async (): Promise<void> => {
        gates.record("A:prompt");
        request.decide(valid, null);
        await gates.awaitFirstCrash();
        gates.record("A:crash");
        gates.throwCrash();
      });
    }
    gates.record("B:factory");
    gates.markSecondEntered();
    await gates.awaitSecondFinish();
    return makeSession("B", gates.record, async (): Promise<void> => {
      gates.record("B:prompt");
      request.decide(valid, null);
      await Promise.resolve();
    });
  };
}

interface LateCrashHarness {
  readonly crash: ProcessCrash;
  readonly runner: PiJudgeRunner;
  readonly trace: readonly string[];
  readonly triggerDuringOpen: () => Promise<void>;
}

function createLateCrashHarness(): LateCrashHarness {
  const nextFactoryEntered = Promise.withResolvers<boolean>();
  const letNextFactoryFinish = Promise.withResolvers<boolean>();
  const letFirstPromptCrash = Promise.withResolvers<boolean>();
  const crash = new ProcessCrash("A late prompt crash while B is opening");
  const trace: string[] = [];
  const sessionFactory = makeSessionFactory({
    awaitFirstCrash: async (): Promise<void> => {
      await letFirstPromptCrash.promise;
    },
    awaitSecondFinish: async (): Promise<void> => {
      await letNextFactoryFinish.promise;
    },
    markSecondEntered: (): void => {
      nextFactoryEntered.resolve(true);
    },
    record: (entry): void => {
      trace.push(entry);
    },
    throwCrash: (): never => {
      throw crash;
    },
  });
  const runner = new PiJudgeRunner({
    extensionPaths: [],
    kitchenHome: "fake-home",
    modelId: "test/model",
    sessionFactory,
  });
  return {
    crash,
    runner,
    trace,
    triggerDuringOpen: async (): Promise<void> => {
      await nextFactoryEntered.promise;
      letFirstPromptCrash.resolve(true);
      await flushMicrotasks();
      await expect(runner.check()).rejects.toBe(crash);
      letNextFactoryFinish.resolve(true);
    },
  };
}

async function verifyLateCrashStopsOpeningRun(): Promise<void> {
  const world = createLateCrashHarness();

  const first = await world.runner.run(input, { signal: new AbortController().signal });
  expect(first).toStrictEqual({ moves: valid, ok: true, sessionFile: SESSION_FILE, summary: null, tokens: TOKENS });

  const second = world.runner.run({ ...input, sessionId: "s2" }, { signal: new AbortController().signal });
  await world.triggerDuringOpen();

  await expect(second).rejects.toBe(world.crash);
  expect(world.trace).not.toContain("B:prompt");
  expect(world.trace).toContain("B:dispose");
}

async function verifyBoundToolList(): Promise<void> {
  const readiness = await withProviderExtHome(async ({ dir, extPath }: Readonly<{ dir: string; extPath: string }>) => {
    const runner = new PiJudgeRunner({
      extensionPaths: [extPath],
      kitchenHome: dir,
      modelId: "test-ext-provider/test-ext-model",
    });
    return runner.check();
  });
  expect(readiness).toStrictEqual({
    contextWindow: EXT_CONTEXT_WINDOW,
    model: "test-ext-provider/test-ext-model",
    ready: true,
  });
}

const crashAndAbortCases: { readonly name: string; readonly verify: () => Promise<void> }[] = [
  {
    name: "after binding the configured provider extensions the model-visible tool list is exactly decide, chat_read, chat_search",
    verify: verifyBoundToolList,
  },
  {
    name: "a late ProcessCrash latched while the next run is opening stops its first prompt",
    verify: verifyLateCrashStopsOpeningRun,
  },
  {
    name: "an abort while the session factory is stuck ends the run, and a session opened later is disposed unprompted",
    verify: verifyAbortWhileOpening,
  },
  {
    name: "an abort while the session is created but not yet bound disposes it at once",
    verify: verifyCreatedSessionDisposedOnAbort,
  },
];

export { crashAndAbortCases };
