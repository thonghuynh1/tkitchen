import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { PiJudgeRunner } from "../../../../../modules/judge/adapters.ts";
import type { JudgeSessionFactory } from "../../../../../modules/judge/adapters.ts";
import { addCard, closeWorld, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";

const input = { cardId: "card-1", pingSeqs: [3], prompt: "judge this", sessionId: "s1" };
const moves = [{ kind: "reply", text: "Done.", to: 3 }];
const control = { signal: new AbortController().signal };
const runner = (sessionFactory: JudgeSessionFactory) =>
  new PiJudgeRunner({ kitchenHome: "unused", modelId: "test/model", guide: "fake", env: {}, sessionFactory });
const session = () => ({
  abort: vi.fn(), activeToolNames: () => ["decide"], contextWindow: 100_000,
  dispose: vi.fn(), failureDetail: () => null, prompt: vi.fn(async (_text: string) => {}),
  sessionFile: "fake.jsonl", tokens: 42, waitForIdle: async () => {},
});

it("Q1 never overlaps sessions when A's open stalls through router abort grace", async () => {
  const world = makeWorld();
  const openA = Promise.withResolvers<ReturnType<typeof session>>();
  const a = session();
  const b = session();
  const events: string[] = [];
  let active = 0;
  let peak = 0;
  let opens = 0;
  const factory = vi.fn<JudgeSessionFactory>(({ ephemeral }) => {
    if (ephemeral) return Promise.resolve(session());
    const name = ++opens === 1 ? "A" : "B";
    const fake = name === "A" ? a : b;
    // Simulate SDK creation having happened, with bind still pending in A's factory.
    events.push(`${name}:created`);
    peak = Math.max(peak, ++active);
    fake.dispose.mockImplementation(() => { events.push(`${name}:disposed`); active--; });
    return name === "A" ? openA.promise : Promise.resolve(b);
  });
  const pi = runner(factory);
  const run = vi.spyOn(pi, "run");
  const aEntry = postPing(world, "@waiter A");
  const bCard = addCard(world);
  const bEntry = postPing(world, "@waiter B", null, bCard);
  const router = world.makeRouter({ runner: pi });
  try {
    await router.start();
    await nextTurn();
    expect(opens).toBe(1);
    world.clock.advance(300_000);
    world.clock.fireTimers();
    await nextTurn();
    expect(run.mock.calls[0]?.[1].signal.aborted).toBe(true);
    world.clock.advance(10_001);
    world.clock.fireTimers();
    router.notify();
    await nextTurn();
    const stalled = {
      opens, runCalls: run.mock.calls.length, active, disposed: a.dispose.mock.calls.length,
      aLabel: world.chatStore.waiterLabel(aEntry)?.status, bLabel: world.chatStore.waiterLabel(bEntry)?.status,
    };
    openA.resolve(a);
    await router.idle();
    console.log("Q1", JSON.stringify({ stalled, events, peak, aPrompts: a.prompt.mock.calls.length, opens }));
    expect(peak).toBeLessThanOrEqual(1);
    expect(opens).toBe(2);
    expect(a.prompt).not.toHaveBeenCalled();
  } finally {
    openA.resolve(a);
    await nextTurn();
    await router.stop();
    closeWorld(world);
  }
});

it("Q2 never opens B while A still runs upstream after abort grace", async () => {
  vi.useFakeTimers();
  const promptStarted = Promise.withResolvers<void>();
  const finishPrompt = Promise.withResolvers<void>();
  const abort = new AbortController();
  const a = session();
  let upstream = false;
  const events: string[] = [];
  a.prompt.mockImplementation(async () => {
    upstream = true;
    events.push("A:prompt");
    promptStarted.resolve();
    await finishPrompt.promise;
    upstream = false;
    events.push("A:idle");
  });
  a.abort.mockImplementation(() => { events.push("A:abort requested"); });
  a.dispose.mockImplementation(() => { a.abort(); events.push("A:disposed locally"); });
  a.waitForIdle = () => finishPrompt.promise;
  let opens = 0;
  const bOpensWhileAUpstream: boolean[] = [];
  const pi = runner(async () => {
    if (++opens === 1) return a;
    events.push("B:open");
    bOpensWhileAUpstream.push(upstream);
    return session();
  });
  const runningA = pi.run(input, { signal: abort.signal });
  let runningB: ReturnType<typeof pi.run> | undefined;
  try {
    await promptStarted.promise;
    abort.abort();
    runningB = pi.run({ ...input, sessionId: "s2" }, control);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(opens).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    console.log("Q2", JSON.stringify({ opens, upstream, disposed: a.dispose.mock.calls.length, events, bOpensWhileAUpstream }));
    expect(bOpensWhileAUpstream).not.toContain(true);
  } finally {
    finishPrompt.resolve();
    await Promise.allSettled([runningA, runningB]);
    vi.useRealTimers();
  }
});

it("Q3 returns aborted for a queued run without opening a session", async () => {
  const checkEntered = Promise.withResolvers<void>();
  const openCheck = Promise.withResolvers<ReturnType<typeof session>>();
  const openRun = Promise.withResolvers<ReturnType<typeof session>>();
  const fake = session();
  const factory = vi.fn<JudgeSessionFactory>(({ ephemeral }) => {
    if (!ephemeral) return openRun.promise;
    checkEntered.resolve();
    return openCheck.promise;
  });
  const pi = runner(factory);
  const check = pi.check();
  await checkEntered.promise;
  const abort = new AbortController();
  let observed: unknown = "pending";
  const run = pi.run(input, { signal: abort.signal }).then((outcome) => { observed = outcome; });
  try {
    await nextTurn();
    expect(factory.mock.calls.map(([request]) => request.ephemeral)).toEqual([true]);
    abort.abort();
    openCheck.resolve(session());
    await check;
    await nextTurn();
    const state = { runOpens: factory.mock.calls.filter(([request]) => !request.ephemeral).length, observed };
    console.log("Q3", JSON.stringify(state));
    expect(state).toMatchObject({ runOpens: 0, observed: { ok: false, reason: "aborted" } });
  } finally {
    openRun.resolve(fake);
    await run;
    console.log("Q3 after releasing the factory", JSON.stringify({ observed, prompts: fake.prompt.mock.calls.length, disposed: fake.dispose.mock.calls.length }));
  }
});

it("Q5 propagates ProcessCrash even when prompt already recorded decide", async () => {
  const crash = new ProcessCrash("immediately after decide");
  const fake = session();
  let toolResult: string | undefined;
  const pi = runner(async ({ decide }) => {
    fake.prompt.mockImplementation(async () => {
      toolResult = decide(moves);
      throw crash;
    });
    return fake;
  });
  const outcome = await pi.run(input, control).then((returned) => ({ returned }), (rejected) => ({ rejected }));
  console.log("Q5", JSON.stringify({ toolResult, outcome, prompts: fake.prompt.mock.calls.length, disposed: fake.dispose.mock.calls.length }));
  expect(toolResult).toBe("Decision recorded.");
  expect("rejected" in outcome ? outcome.rejected : undefined).toBe(crash);
});
