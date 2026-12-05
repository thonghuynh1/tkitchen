import { JUDGE_NUDGE, PiJudgeRunner } from "../adapters.ts";
import type { JudgeSessionFactory, JudgeSessionLike, JudgeSessionRequest } from "../adapters.ts";
import { expect, it, vi } from "vitest";
import { verifyLateCrashStopsOpeningRun } from "./pi-judge-crash.ts";

interface FakeDecider {
  readonly decide: (moves: unknown) => string;
}

interface FakeHandle extends FakeDecider {
  readonly prompts: readonly string[];
  readonly toolTexts: readonly string[];
  readonly disposed: () => boolean;
  readonly abortCalls: () => number;
}

type FakeBehavior = (handle: FakeDecider, text: string) => Promise<void>;

const SESSION_FILE = "fake/judge-session.jsonl";
const TOKENS = 42;
const CONTEXT_WINDOW = 100_000;
const PING_SEQ = 3;
const OTHER_SEQ = 9;
const FIRST = 0;
const SECOND = 1;
const ONE_CALL = 1;

function noSessionYet(): string {
  return "no session yet";
}

interface FakeCallbacks {
  readonly noteAbort: () => void;
  readonly noteDispose: () => void;
  readonly notePrompt: (text: string) => void;
}

function makeSession(behavior: FakeBehavior, handle: FakeDecider, callbacks: FakeCallbacks): JudgeSessionLike {
  return {
    abort: (): void => {
      callbacks.noteAbort();
    },
    activeToolNames: (): string[] => ["decide"],
    contextWindow: CONTEXT_WINDOW,
    dispose: (): void => {
      callbacks.noteDispose();
    },
    failureDetail: (): null => null,
    prompt: async (text: string): Promise<void> => {
      callbacks.notePrompt(text);
      await behavior(handle, text);
    },
    sessionFile: SESSION_FILE,
    tokens: TOKENS,
    waitForIdle: async (): Promise<void> => {
      await Promise.resolve();
    },
  };
}

function fakeWorld(behavior: FakeBehavior): { handle: FakeHandle; runner: PiJudgeRunner } {
  let aborts = 0;
  let disposedFlag = false;
  let currentDecide: (moves: unknown) => string = noSessionYet;
  const prompts: string[] = [];
  const toolTexts: string[] = [];
  const handle: FakeHandle = {
    abortCalls: (): number => aborts,
    decide: (moves: unknown): string => {
      const text = currentDecide(moves);
      toolTexts.push(text);
      return text;
    },
    disposed: (): boolean => disposedFlag,
    prompts,
    toolTexts,
  };
  const session = makeSession(behavior, handle, {
    noteAbort: (): void => {
      aborts += ONE_CALL;
    },
    noteDispose: (): void => {
      disposedFlag = true;
    },
    notePrompt: (text: string): void => {
      prompts.push(text);
    },
  });
  async function factory(request: JudgeSessionRequest): Promise<JudgeSessionLike> {
    currentDecide = request.decide;
    return session;
  }
  const runner = new PiJudgeRunner({
    extensionPaths: [],
    kitchenHome: "fake-home",
    modelId: "test/model",
    sessionFactory: factory,
  });
  return { handle, runner };
}

const input = { cardId: "card-1", pingSeqs: [PING_SEQ], prompt: "judge this", sessionId: "s1" };
const valid = [{ kind: "reply", text: "Done.", to: PING_SEQ }];

async function decideValid(handle: FakeDecider): Promise<void> {
  handle.decide(valid);
  await Promise.resolve();
}
async function decideInvalidThenValid(handle: FakeDecider): Promise<void> {
  handle.decide([{ kind: "reply", text: "wrong ping", to: OTHER_SEQ }]);
  handle.decide(valid);
  await Promise.resolve();
}
async function decideTwice(handle: FakeDecider): Promise<void> {
  handle.decide(valid);
  handle.decide([{ kind: "escalate", reason: "a person must look", to: PING_SEQ }]);
  await Promise.resolve();
}
async function decideOnNudge(handle: FakeDecider, text: string): Promise<void> {
  if (text === JUDGE_NUDGE) {
    handle.decide(valid);
  }
  await Promise.resolve();
}
async function neverDecide(): Promise<void> {
  await Promise.resolve();
}
async function verifyValid(): Promise<void> {
  const world = fakeWorld(decideValid);
  const outcome = await world.runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({ moves: valid, ok: true, sessionFile: SESSION_FILE, tokens: TOKENS });
  expect(world.handle.disposed()).toBe(true);
  expect(world.handle.prompts).toStrictEqual(["judge this"]);
}

async function verifyInvalidThenValid(): Promise<void> {
  const world = fakeWorld(decideInvalidThenValid);
  const outcome = await world.runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({ moves: valid, ok: true, sessionFile: SESSION_FILE, tokens: TOKENS });
  expect(world.handle.toolTexts[FIRST]).toContain("outside the session");
  expect(world.handle.toolTexts[SECOND]).toBe("Decision recorded.");
}

async function verifySecondIgnored(): Promise<void> {
  const world = fakeWorld(decideTwice);
  const outcome = await world.runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({ moves: valid, ok: true, sessionFile: SESSION_FILE, tokens: TOKENS });
  expect(world.handle.toolTexts[SECOND]).toBe("Decision already recorded.");
}

async function verifyNudgeThenValid(): Promise<void> {
  const world = fakeWorld(decideOnNudge);
  const outcome = await world.runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({ moves: valid, ok: true, sessionFile: SESSION_FILE, tokens: TOKENS });
  expect(world.handle.prompts).toStrictEqual(["judge this", JUDGE_NUDGE]);
}

async function verifyNoDecide(): Promise<void> {
  const world = fakeWorld(neverDecide);
  const outcome = await world.runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({
    detail: "the session settled without calling decide",
    ok: false,
    reason: "no-decide",
    sessionFile: SESSION_FILE,
  });
  expect(world.handle.prompts).toStrictEqual(["judge this", JUDGE_NUDGE]);
  expect(world.handle.disposed()).toBe(true);
}

interface AbortWorld {
  readonly world: ReturnType<typeof fakeWorld>;
  readonly controller: AbortController;
  readonly running: Promise<unknown>;
  readonly release: () => void;
  readonly started: Promise<boolean>;
}

function abortWorld(): AbortWorld {
  const gate = Promise.withResolvers<boolean>();
  const startedGate = Promise.withResolvers<boolean>();
  async function hang(): Promise<void> {
    startedGate.resolve(true);
    await gate.promise;
  }
  const world = fakeWorld(hang);
  const controller = new AbortController();
  const running = world.runner.run(input, { signal: controller.signal });
  return {
    controller,
    release: (): void => {
      gate.resolve(true);
    },
    running,
    started: startedGate.promise,
    world,
  };
}

interface MidRun {
  readonly started: Promise<boolean>;
  readonly abort: () => void;
  readonly handle: FakeHandle;
  readonly running: Promise<unknown>;
  readonly release: () => void;
}

async function abortMidRun(run: MidRun): Promise<void> {
  await run.started;
  run.abort();
  expect(run.handle.abortCalls()).toBe(ONE_CALL);
  run.handle.decide(valid);
  const probe = await Promise.race([run.running, Promise.resolve("pending")]);
  expect(probe).toBe("pending");
  run.release();
}

async function verifyAbort(): Promise<void> {
  const run = abortWorld();
  await abortMidRun({
    abort: (): void => {
      run.controller.abort();
    },
    handle: run.world.handle,
    release: run.release,
    running: run.running,
    started: run.started,
  });
  const outcome = await run.running;
  expect(outcome).toStrictEqual({
    detail: "aborted by the caller",
    ok: false,
    reason: "aborted",
    sessionFile: SESSION_FILE,
  });
  expect(run.world.handle.toolTexts[FIRST]).toContain("ignored");
  expect(run.world.handle.disposed()).toBe(true);
}

async function forbiddenFactory(): Promise<JudgeSessionLike> {
  throw new Error("must not be called");
}

async function verifyModelNotSet(): Promise<void> {
  const factory = vi.fn<JudgeSessionFactory>(forbiddenFactory);
  const runner = new PiJudgeRunner({ kitchenHome: "fake-home", sessionFactory: factory });
  await expect(runner.check()).resolves.toStrictEqual({ ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" });
  const outcome = await runner.run(input, { signal: new AbortController().signal });
  expect(outcome).toStrictEqual({
    detail: "TKITCHEN_JUDGE_MODEL is not set",
    ok: false,
    reason: "error",
    sessionFile: null,
  });
  expect(factory).not.toHaveBeenCalled();
}

async function verifyBadModelRef(): Promise<void> {
  const runner = new PiJudgeRunner({ kitchenHome: "fake-home", modelId: "claude-sonnet-5-5" });
  await expect(runner.check()).resolves.toStrictEqual({
    ready: false,
    reason: "TKITCHEN_JUDGE_MODEL is not a provider/model ref: claude-sonnet-5-5",
  });
}

async function verifyCheckReady(): Promise<void> {
  const world = fakeWorld(neverDecide);
  await expect(world.runner.check()).resolves.toStrictEqual({
    contextWindow: CONTEXT_WINDOW,
    model: "test/model",
    ready: true,
  });
  expect(world.handle.prompts).toStrictEqual([]);
  expect(world.handle.disposed()).toBe(true);
}

const cases: { readonly name: string; readonly verify: () => Promise<void> }[] = [
  { name: "valid decide returns moves, tokens and sessionFile", verify: verifyValid },
  { name: "invalid decide returns error then valid decide succeeds", verify: verifyInvalidThenValid },
  { name: "second valid decide is ignored", verify: verifySecondIgnored },
  { name: "nudges once then valid decide succeeds", verify: verifyNudgeThenValid },
  { name: "nudges once on missing decide then fails", verify: verifyNoDecide },
  { name: "abort waits for idle and ignores late decide", verify: verifyAbort },
  { name: "reports TKITCHEN_JUDGE_MODEL is not set without opening a session", verify: verifyModelNotSet },
  { name: "rejects a model ref without a provider", verify: verifyBadModelRef },
  { name: "check reports ready from the session without sending a prompt", verify: verifyCheckReady },
  {
    name: "a late ProcessCrash latched while the next run is opening stops its first prompt",
    verify: verifyLateCrashStopsOpeningRun,
  },
];

it.each(cases)(
  "$name",
  async (testCase): Promise<void> => {
    expect.hasAssertions();
    await testCase.verify();
  },
  10_000,
);
