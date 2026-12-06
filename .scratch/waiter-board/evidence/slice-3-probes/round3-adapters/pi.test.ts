import { setImmediate as turn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { PiJudgeRunner } from "../../../../../modules/judge/adapters.ts";
import type { JudgeSessionFactory } from "../../../../../modules/judge/adapters.ts";
import { addCard, closeWorld, judgeRows, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";

const input = { cardId: "card-1", pingSeqs: [3], prompt: "A", sessionId: "s1" };
const runner = (sessionFactory: JudgeSessionFactory) =>
  new PiJudgeRunner({ kitchenHome: "unused", modelId: "test/model", guide: "fake", env: {}, sessionFactory });
const fake = () => ({
  abort: vi.fn(), activeToolNames: () => ["decide"], contextWindow: 100_000,
  dispose: vi.fn(), failureDetail: () => null, prompt: vi.fn((_text: string) => Promise.resolve()),
  sessionFile: "fake.jsonl", tokens: 42, waitForIdle: () => Promise.resolve(),
});
const moves = (to: number) => [{ kind: "reply", text: "Done.", to }];
const state = (promise: Promise<unknown>) => promise.then(value => ({ value }), error => ({ error }));
const control = () => ({ signal: new AbortController().signal });
const flush = () => vi.advanceTimersByTimeAsync(0);

it.each([
  { name: "within window, normal dispose", at: 10, throwingDispose: "none" },
  { name: "within window, A dispose throws", at: 10, throwingDispose: "A" },
  { name: "after window, normal dispose", at: 51, throwingDispose: "none" },
  { name: "after window, B dispose throws", at: 51, throwingDispose: "B" },
])("M2 rejects identical crash without opening B ($name)", async ({ name, at, throwingDispose }) => {
  vi.useFakeTimers();
  const crash = new ProcessCrash("late A crash");
  const disposeError = new Error("dispose failed");
  const a = fake();
  const b = fake();
  const pending = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<string>();
  (throwingDispose === "A" ? a.dispose : b.dispose).mockImplementation(() => {
    if (throwingDispose !== "none") throw disposeError;
  });
  const factory = vi.fn<JudgeSessionFactory>(({ decide }) => {
    if (factory.mock.calls.length === 1) {
      // Return the awaited promise directly so pending.reject queues tryTurn's reaction.
      a.prompt.mockImplementation(() => {
        accepted.resolve(decide(moves(3)));
        return pending.promise;
      });
      return Promise.resolve(a);
    }
    return Promise.resolve(b);
  });
  const pi = runner(factory);
  const runningA = state(pi.run(input, control()));
  try {
    expect(await accepted.promise).toBe("Decision recorded.");
    await vi.advanceTimersByTimeAsync(at);
    expect(a.dispose).toHaveBeenCalledTimes(at < 50 ? 0 : 1);
    pending.reject(crash);
    const runningB = state(pi.run({ ...input, cardId: "card-2", prompt: "B", sessionId: "s2" }, control()));
    await flush();
    const [outcomeA, outcomeB] = await Promise.all([runningA, runningB]);
    const bOpens = factory.mock.calls.length - 1;
    const summarize = (outcome: Awaited<typeof runningA>) => "value" in outcome ? "returned" :
      outcome.error === crash ? "identical ProcessCrash" : outcome.error === disposeError ? "dispose error" : String(outcome.error);
    console.log("M2", JSON.stringify({ name, at, a: summarize(outcomeA), b: summarize(outcomeB), bOpens,
      bPrompts: b.prompt.mock.calls.length, aDisposed: a.dispose.mock.calls.length, bDisposed: b.dispose.mock.calls.length }));
    expect.soft(bOpens, "B factory opens").toBe(0);
    expect.soft("error" in outcomeB ? outcomeB.error : undefined, "B rejects identical crash").toBe(crash);
    expect.soft(b.prompt, "B never prompts").not.toHaveBeenCalled();
    if (at < 50) expect("error" in outcomeA ? outcomeA.error : undefined, "A rejects identical crash").toBe(crash);
  } finally {
    pending.resolve();
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  }
});

it.each([70, 30])("M3 posts with %i ms left and stalled teardown", async (remaining) => {
  const world = makeWorld();
  vi.useFakeTimers();
  const ask = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<string>();
  const teardown = Promise.withResolvers<void>();
  const session = fake();
  const pi = runner(async ({ decide }) => {
    session.prompt.mockImplementation(async () => {
      await ask.promise;
      accepted.resolve(decide(moves(1)));
      await teardown.promise;
    });
    return session;
  });
  const router = world.makeRouter({ runner: { check: world.runner.check.bind(world.runner), run: pi.run.bind(pi) } });
  const ping = postPing(world, "@waiter decide before deadline");
  const snapshot = () => ({ time: world.clock.now().toISOString(), label: world.chatStore.waiterLabel(ping)?.status,
    postedAt: judgeRows(world).sessions[0]?.["posted_at"], disposed: session.dispose.mock.calls.length });
  const tick = async (ms: number) => {
    world.clock.advance(ms);
    world.clock.fireTimers();
    await vi.advanceTimersByTimeAsync(ms);
  };
  try {
    await router.start();
    await flush();
    await tick(300_000 - remaining);
    ask.resolve();
    expect(await accepted.promise).toBe("Decision recorded.");
    await flush();
    const atDecide = snapshot();
    if (remaining > 50) await tick(50);
    await tick(remaining - 1 - (remaining > 50 ? 50 : 0));
    const beforeDeadline = snapshot();
    await tick(1);
    const atDeadline = snapshot();
    await tick(51);
    await router.idle();
    console.log("M3", JSON.stringify({ remaining, atDecide, beforeDeadline, atDeadline, final: snapshot() }));
    expect(beforeDeadline.label).toBe("replied");
  } finally {
    ask.resolve();
    teardown.resolve();
    await vi.runAllTimersAsync();
    await router.stop();
    vi.useRealTimers();
    closeWorld(world);
  }
});

it.each(["deadline", "archive"])("M4 frees host slot within 10 s of %s with factory stuck", async (reason) => {
  const world = makeWorld();
  const a = fake();
  const b = fake();
  const never = new Promise<void>(() => {});
  let opens = 0;
  const pi = runner(async ({ decide, ephemeral }) => {
    if (ephemeral) return fake();
    if (++opens === 1) {
      await never;
      return a;
    }
    b.prompt.mockImplementation(async () => { decide(moves(1)); });
    return b;
  });
  const run = vi.spyOn(pi, "run");
  const router = world.makeRouter({ runner: pi });
  const aPing = postPing(world, "@waiter A");
  const bPing = postPing(world, "@waiter B", null, addCard(world));
  const tick = async (ms: number) => {
    world.clock.advance(ms);
    world.clock.fireTimers();
    await turn();
  };
  const snapshot = () => ({ opens, runCalls: run.mock.calls.length, aDisposed: a.dispose.mock.calls.length,
    bPrompts: b.prompt.mock.calls.length, aLabel: world.chatStore.waiterLabel(aPing)?.status,
    bLabel: world.chatStore.waiterLabel(bPing)?.status, holds: judgeRows(world).holds.length });
  try {
    await router.start();
    await turn();
    expect(opens).toBe(1);
    if (reason === "deadline") await tick(300_000);
    else {
      expect(world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString()).archived).toBe(true);
      router.cardArchived(world.cardId);
      await turn();
    }
    expect(run.mock.calls[0]?.[1].signal.aborted).toBe(true);
    const afterAbort = snapshot();
    await tick(10_001);
    const afterGrace = snapshot();
    router.notify();
    await turn();
    await tick(49_999);
    router.notify();
    await turn();
    console.log("M4", JSON.stringify({ reason, afterAbort, afterGrace, after60000ms: snapshot() }));
    expect(afterGrace.opens, "second factory opens by grace").toBe(2);
    expect(snapshot().bLabel).toBe("replied");
  } finally {
    const stopped = router.stop();
    await tick(5_001);
    await stopped;
    closeWorld(world);
  }
});
