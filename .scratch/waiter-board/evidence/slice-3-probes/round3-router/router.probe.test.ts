import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatEntryId } from "../../../../../modules/chat/index.ts";
import type { JudgeOutcome } from "../../../../../modules/judge/index.ts";
import { addCard, closeWorld, judgeRows, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";
import type { World } from "../../../../../modules/judge/tests/router-world.ts";
import { BackgroundScheduler, SystemClock } from "../../../../../modules/platform/adapters.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";
import { KitchenStore } from "../../../../../modules/triggers/adapters.ts";
import { waiterPingId } from "../../../../../modules/waiter/index.ts";

let world: World;
let store: KitchenStore;
const clock = new SystemClock();
const scheduler = new BackgroundScheduler();
const ready = { ready: true, model: "scripted", contextWindow: 1_000_000 } as const;

beforeEach(() => {
  world = makeWorld();
  vi.spyOn(world.clock, "now").mockImplementation(() => clock.now());
  store = new KitchenStore(join(world.dir, "kitchen.db"), { busyTimeoutMs: 250, retryBusy: false }, () =>
    clock.now().toISOString(),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
  closeWorld(world);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeRouter(overrides: Parameters<World["makeRouter"]>[0] = {}) {
  return world.makeRouter({ clock, scheduler, store, ...overrides });
}
function status(ping: ChatEntryId) {
  return world.chatStore.waiterLabel(ping)?.status;
}
function dbState(ping: ChatEntryId) {
  const { holds, sessions } = judgeRows(world);
  return {
    holds: holds.map(({ token }) => token),
    sessions: sessions.map(({ id, status, failure, post_result }) => ({ id, status, failure, post_result })),
    answers: store.pingAnswers().map(({ entryId, state }) => ({ entryId, state })),
    dispositions: store.listDispositions({ consumer: "judge" }).length,
    label: world.chatStore.waiterLabel(ping),
    replies: world.chatStore.listEntriesAfter(world.cardId, 0).filter(({ authorLogin }) => authorLogin === "waiter").length,
  };
}
function busyCode(error: unknown) {
  return (error as { errcode?: number }).errcode;
}

it("N1: compensate failed start without an orphaned hold or lost wake", async () => {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"));
  const ping = postPing(world, "@waiter compensate my failed start");
  const router = makeRouter({ caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 2000 } });
  let locked = false;
  const trace: { event: string; slots: number; holds: unknown[] }[] = [];
  function record(event: string) {
    trace.push({ event, slots: router.sessionSlots().length, holds: dbState(ping).holds });
  }
  let blocked = 0;
  const take = store.takeHold.bind(store);
  vi.spyOn(store, "takeHold").mockImplementation((...args) => {
    const result = take(...args);
    record(`take:${result}`);
    if (trace.length === 1 || (!result && !locked && blocked === 2)) {
      // Competing writer after the initial acquisition, then again after a wake finds the hold.
      db.exec("BEGIN IMMEDIATE");
      locked = true;
    }
    return result;
  });
  const begin = store.startSession.bind(store);
  vi.spyOn(store, "startSession").mockImplementation((input) => {
    try {
      begin(input);
    } catch (error) {
      record(`start:errcode=${busyCode(error)}`);
      throw error;
    }
  });
  const release = store.releaseHold.bind(store);
  vi.spyOn(store, "releaseHold").mockImplementation((...args) => {
    try {
      release(...args);
      record("release:ok");
    } catch (error) {
      record(`release:errcode=${busyCode(error)}`);
      if (++blocked >= 2 && locked) {
        // After the second failure, let the deadline and wake transact; after the third, let release finish.
        db.exec("ROLLBACK");
        locked = false;
      }
      throw error;
    }
  });
  const fail = store.failSession.bind(store);
  vi.spyOn(store, "failSession").mockImplementation((input) => {
    fail(input);
    record(`fail:${input.failure}`);
  });
  try {
    await router.start();
    expect(trace.map(({ event }) => event)).toContain("start:errcode=5");
    expect(trace.map(({ event }) => event)).toContain("release:errcode=5");
    await delay(9250); // No notify/Retry/new letter, through deadline, wake and compensation.
    await router.idle();
    const final = dbState(ping);
    console.log("N1", JSON.stringify({ trace, final, slots: router.sessionSlots() }));
    expect.soft(trace.filter(({ event, slots }) => event.startsWith("take:false") && slots === 0).flatMap(({ holds }) => holds),
      "no orphaned hold at the wake after the deadline").toEqual([]);
    expect.soft(final.holds.filter((token) => !router.sessionSlots().some(({ sessionKey }) => sessionKey === token)),
      "no hold without a slot at final quiescence").toEqual([]);
    expect(["not_answered", "replied"], "terminal label without outside wake").toContain(final.label?.status);
  } finally {
    if (locked) db.exec("ROLLBACK");
    db.close();
  }
});

for (const injected of [true, false]) {
  it(`N2: keep thinking across old projection retry (${injected ? "microtask delivery" : "real timer"})`, async () => {
    const ping = postPing(world, "@waiter old timer versus a new run");
    const db = new DatabaseSync(world.boardPath);
    db.exec("CREATE TRIGGER probe_label BEFORE UPDATE OF answer ON waiter_delivery WHEN NEW.answer IS NULL BEGIN SELECT RAISE(ABORT, 'N2 seed projection retry'); END");
    const written: { answer: string | null; answerRows: string[] }[] = [];
    const oldTimer = deferred<void>();
    const systemSettled = deferred<void>();
    let dueAt = 0;
    let seeded = false;
    const set = world.chatStore.setAnswer.bind(world.chatStore);
    vi.spyOn(world.chatStore, "setAnswer").mockImplementation((entry, answer, reason) => {
      try {
        const revision = set(entry, answer, reason);
        written.push({ answer, answerRows: store.pingAnswers().map(({ state }) => state) });
        if (answer === "thinking" && seeded && dueAt !== 0 && written.length === 1) {
          if (injected) {
            oldTimer.resolve();
          } else {
            // Make the real old timer overdue during the synchronous label write. No callback can run yet.
            const until = dueAt + 25;
            while (performance.now() < until) { /* keep the JS frame on stack */ }
          }
        }
        return revision;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "N2 seed projection retry") throw error;
        seeded = true;
        db.exec("DROP TRIGGER probe_label");
        throw error;
      }
    });
    const router = makeRouter({ scheduler: { sleep: (ms) => {
      if (ms !== 1000 || dueAt !== 0) return scheduler.sleep(ms);
      dueAt = performance.now() + ms;
      if (injected) return oldTimer.promise;
      const sleeping = scheduler.sleep(ms);
      void sleeping.then(() => systemSettled.resolve());
      return sleeping;
    } } });
    try {
      world.runner.holdRun();
      await router.start();
      expect(seeded).toBe(true);
      expect(dueAt).toBeGreaterThan(0);
      if (!injected) await Promise.race([systemSettled.promise, delay(250)]);
      const running = dbState(ping);
      expect(running.sessions).toMatchObject([{ status: "running" }]);
      expect(running.answers).toMatchObject([{ state: "judging" }]);
      const runningWrites = [...written];
      world.runner.releaseRun();
      await router.idle();
      console.log("N2", JSON.stringify({ injected, runningWrites, running, final: status(ping) }));
      if (!injected) expect(runningWrites).toContainEqual({ answer: "thinking", answerRows: ["judging"] });
      expect.soft(running.label?.status, "label while judging").toBe("thinking");
      expect(status(ping)).toBe("replied");
    } finally {
      db.close();
    }
  });
}

it("N3a: rejected recovery backoff keeps the boot gate closed", async () => {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"));
  const ping = postPing(world, "@waiter do not run before recovery");
  const recovery = store.recoverAtStart.bind(store);
  const trace: string[] = [];
  const check = world.runner.check.bind(world.runner);
  vi.spyOn(world.runner, "check").mockImplementation(() => {
    trace.push("check");
    return check();
  });
  vi.spyOn(store, "recoverAtStart").mockImplementation((now) => {
    try {
      recovery(now);
      trace.push("recovery:ok");
    } catch (error) {
      trace.push(`recovery:errcode=${busyCode(error)}`);
      throw error;
    }
  });
  const backoff = deferred<void>();
  let flagged = false;
  const router = makeRouter({ scheduler: { sleep: (ms) => {
    if (ms === 1000 && !flagged) {
      flagged = true;
      trace.push("backoff:ordinary-error");
      return backoff.promise;
    }
    return scheduler.sleep(ms);
  } } });
  db.exec("BEGIN IMMEDIATE");
  const started = router.start().then(() => "resolved", () => "rejected");
  try {
    expect(trace).toEqual(["recovery:errcode=5", "backoff:ordinary-error"]);
  } finally {
    db.exec("ROLLBACK");
    db.close();
    backoff.reject(new Error("N3a ordinary backoff rejection"));
  }
  const start = await Promise.race([started, delay(1500, "pending")]);
  await router.idle();
  console.log("N3a", JSON.stringify({ start, trace, runs: world.runner.calls.length, label: status(ping) }));
  if (!trace.includes("recovery:ok")) {
    expect.soft(trace, "no readiness before successful recovery").not.toContain("check");
    expect(world.runner.calls, "no run before successful recovery").toHaveLength(0);
  } else {
    expect(trace.indexOf("recovery:ok")).toBeLessThan(trace.indexOf("check"));
  }
});

it("N3b: repeated start preserves or refuses a live hold", async () => {
  const ping = postPing(world, "@waiter running during a second start");
  const router = makeRouter();
  world.runner.holdRun();
  await router.start();
  const before = dbState(ping);
  expect(before.sessions).toMatchObject([{ status: "running" }]);
  expect(before.holds).toEqual(router.sessionSlots().map(({ sessionKey }) => sessionKey));
  expect(before.holds).toHaveLength(1);
  const second = await router.start().then(() => "resolved", () => "refused");
  const after = dbState(ping);
  world.runner.releaseRun();
  await router.idle();
  console.log("N3b", JSON.stringify({ second, before, after, final: dbState(ping) }));
  expect.soft(after.holds, "even a refused start must not delete the live hold").toEqual(before.holds);
  expect(after.sessions).toEqual(before.sessions);
});

it("N4: an invalidated boot check does not start another check after stop", async () => {
  const ping = postPing(world, "@waiter Retry during startup");
  store.markNotAnswered({ cardId: world.cardId, triggerIds: [waiterPingId(world.cardId, ping)], reason: "previous error" });
  const old = deferred<typeof ready>();
  const trace: string[] = [];
  vi.spyOn(world.runner, "check").mockImplementationOnce(() => {
    trace.push("check:boot");
    return old.promise;
  }).mockImplementation(async () => {
    trace.push("check:fresh");
    return ready;
  });
  const router = makeRouter();
  const started = router.start();
  expect(trace).toEqual(["check:boot"]);
  expect(await router.retry(world.cardId, ping)).toBe("retried");
  trace.push("retry");
  await router.stop();
  trace.push("stop");
  old.resolve(ready);
  await started;
  await router.idle();
  console.log("N4", JSON.stringify({ trace, runs: world.runner.calls.length, label: status(ping) }));
  expect(trace.slice(trace.indexOf("stop") + 1), "readiness checks started after stop").toEqual([]);
});

for (const settlement of ["failSession", "applyJudgment"] as const) {
  it(`N5: crash latch fences sleeping ${settlement}`, async () => {
    const other = addCard(world);
    const ping = postPing(world, "@waiter settlement is going to sleep");
    postPing(world, "@waiter independently crashes", null, other);
    const router = makeRouter({ caps: { maxParallel: 2, maxPerHour: 10, timeoutMs: 30_000 } });
    const crasher = deferred<JudgeOutcome>();
    const boom = new ProcessCrash("N5 independent runner crash");
    const attemptErrors: number[] = [];
    let attempts = 0;
    let retrySleep = false;
    const fail = store.failSession.bind(store);
    const apply = store.applyJudgment.bind(store);
    function observe<T>(task: () => T): T {
      attempts += 1;
      try {
        return task();
      } catch (error) {
        attemptErrors.push(busyCode(error) ?? -1);
        throw error;
      }
    }
    if (settlement === "failSession") {
      world.runner.fault = "error";
      vi.spyOn(store, "failSession").mockImplementation((input) => observe(() => fail(input)));
    } else {
      vi.spyOn(store, "applyJudgment").mockImplementation((input) => observe(() => apply(input)));
    }
    world.runner.holdRun();
    const run = world.runner.run.bind(world.runner);
    const runs = vi.spyOn(world.runner, "run").mockImplementationOnce(run).mockReturnValueOnce(crasher.promise);
    const retryWoke = deferred<void>();
    const actualSleep = scheduler.sleep.bind(scheduler);
    vi.spyOn(scheduler, "sleep").mockImplementation((ms) => {
      const sleeping = actualSleep(ms);
      if (ms === 1000) {
        retrySleep = true;
        void sleeping.then(() => retryWoke.resolve());
      }
      return sleeping;
    });
    await router.start();
    expect(runs).toHaveBeenCalledTimes(2);
    expect(dbState(ping).sessions).toMatchObject([{ status: "running" }, { status: "running" }]);
    const lock = new DatabaseSync(join(world.dir, "kitchen.db"));
    lock.exec("BEGIN IMMEDIATE");
    try {
      world.runner.releaseRun();
      await delay(0); // All immediate settlement microtasks have run under the lock.
      expect(attemptErrors).toEqual([5]);
      expect(retrySleep).toBe(true);
    } finally {
      lock.exec("ROLLBACK");
      lock.close();
    }
    crasher.reject(boom);
    await delay(0);
    expect(Reflect.get(router, "crash")).toBe(boom);
    expect(Reflect.get(router, "stopped")).toBe(true);
    expect(attempts).toBe(1);
    const latched = dbState(ping);
    await Promise.race([retryWoke.promise, delay(1600)]);
    await delay(0);
    const after = dbState(ping);
    console.log("N5", JSON.stringify({ settlement, attemptErrors, attempts, latched, after }));
    expect(after, "durable judge/board state after a latched crash").toEqual(latched);
  });
}
