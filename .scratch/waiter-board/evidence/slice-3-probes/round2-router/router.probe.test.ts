import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatEntryId } from "../../../../../modules/chat/index.ts";
import { closeWorld, judgeRows, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";
import type { World } from "../../../../../modules/judge/tests/router-world.ts";
import { waiterPingId } from "../../../../../modules/waiter/index.ts";

let world: World;
beforeEach(() => {
  world = makeWorld();
});
afterEach(() => {
  vi.restoreAllMocks();
  closeWorld(world);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ready = { ready: true, model: "scripted", contextWindow: 1_000_000 } as const;
const unavailable = "no waiter on this host";
const firstBackoff = 1000;
async function flush(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}
async function advance(ms: number): Promise<void> {
  world.clock.advance(ms);
  world.clock.fireTimers();
  await flush();
}
async function recoveryWindow(): Promise<void> {
  for (const ms of [firstBackoff, 2000, 4000, 8000, 30_000, 300_000, 30_000]) await advance(ms);
}
function snapshot() {
  const { holds, sessions } = judgeRows(world);
  return {
    holds: holds.map(({ token }) => token),
    slots: world.router.sessionSlots().map(({ sessionKey }) => sessionKey),
    sessions: sessions.map(({ id, status, failure, post_result }) => ({ id, status, failure, post_result })),
    answers: world.judge.pingAnswers().map(({ entryId, state, reason }) => ({ entryId, state, reason })),
    eligible: world.judge.eligiblePings().map(({ meta }) => meta.entryId),
    runs: world.runner.calls.length,
  };
}
function status(id: ChatEntryId) {
  return world.chatStore.waiterLabel(id)?.status;
}

// Fail a real kitchen.db write exactly once, then leave SQLite writable during router backoff.
function oneWriteFault<Input>(write: (input: Input) => void, where: string, marker: string) {
  const databasePath = join(world.dir, "kitchen.db");
  function exec(sql: string) {
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  exec(`CREATE TRIGGER probe_once ${where} BEGIN SELECT RAISE(ABORT, '${marker}'); END`);
  const errors: string[] = [];
  return {
    errors,
    attempt(input: Input): void {
      try {
        write(input);
      } catch (error) {
        errors.push((error as Error).message);
        exec("DROP TRIGGER probe_once");
        throw error;
      }
    },
  };
}

async function startFailingRun() {
  world.runner.fault = "error";
  world.runner.holdRun();
  const a = postPing(world, "@waiter A");
  await world.router.start();
  const running = snapshot();
  expect(running).toMatchObject({ runs: 1, sessions: [{ status: "running" }], answers: [{ state: "judging" }] });
  expect(running.holds).toEqual(running.slots);
  expect(running.holds).toHaveLength(1);
  const fault = oneWriteFault(
    world.kitchen.failSession.bind(world.kitchen),
    "BEFORE UPDATE OF status ON judge_session WHEN NEW.status = 'failed'",
    "P1/P2 failSession write",
  );
  vi.spyOn(world.kitchen, "failSession").mockImplementationOnce(fault.attempt);
  return { a, faults: fault.errors };
}

it("P1: keep the slot until durable failure settlement", async () => {
  const { a, faults } = await startFailingRun();
  world.runner.releaseRun();
  await flush();
  expect(faults).toEqual(["P1/P2 failSession write"]);
  const beforeBackoff = snapshot();
  await recoveryWindow();
  const final = { ...snapshot(), label: world.chatStore.waiterLabel(a) };
  console.log("P1", JSON.stringify({ faults, beforeBackoff, final }));
  expect
    .soft(
      beforeBackoff.holds.filter((token) => !beforeBackoff.slots.includes(token)),
      "hold tokens without slots",
    )
    .toEqual([]);
  expect(final.label).toMatchObject({ status: "not_answered", reason: "waiter error" });
});

it("P2: same-card B completes without another wake after A settles", async () => {
  const { a, faults } = await startFailingRun();
  const takeHold = world.kitchen.takeHold.bind(world.kitchen);
  const takes: { card: string; accepted: boolean }[] = [];
  vi.spyOn(world.kitchen, "takeHold").mockImplementation((card, token, at) => {
    const accepted = takeHold(card, token, at);
    takes.push({ card, accepted });
    return accepted;
  });
  const b = postPing(world, "@waiter B on A's card");
  world.router.notify(); // Only external wake; B is still queued when the capped slot is occupied.
  await flush();
  expect(status(b)).toBe("received");
  world.runner.fault = null;
  world.runner.releaseRun();
  await flush();
  expect(faults).toEqual(["P1/P2 failSession write"]);
  const beforeBackoff = { ...snapshot(), takes: [...takes] };
  await recoveryWindow();
  const final = { ...snapshot(), a: status(a), b: status(b), takes };
  console.log("P2", JSON.stringify({ faults, beforeBackoff, final }));
  expect(final.a).toBe("not_answered");
  expect(["replied", "not_answered"], "B's terminal label without outside wake").toContain(final.b);
});

it("P3: Retry during boot requires a fresh check before run", async () => {
  const a = postPing(world, "@waiter retry at boot");
  world.kitchen.markNotAnswered({
    cardId: world.cardId,
    triggerIds: [waiterPingId(world.cardId, a)],
    reason: "earlier failure",
  });
  const bootCheck = deferred<typeof ready>();
  const zeroSleep = deferred<void>();
  const trace: string[] = [];
  const sleep = world.clock.sleep.bind(world.clock);
  vi.spyOn(world.clock, "sleep").mockImplementation((ms) => (ms === 0 ? zeroSleep.promise : sleep(ms)));
  const check = vi
    .spyOn(world.runner, "check")
    .mockImplementation(async () => {
      trace.push("check:fresh");
      return ready;
    })
    .mockImplementationOnce(() => {
      trace.push("check:boot");
      return bootCheck.promise;
    });
  const run = world.runner.run.bind(world.runner);
  vi.spyOn(world.runner, "run").mockImplementation((...args) => {
    trace.push("run");
    return run(...args);
  });
  const start = world.router.start();
  expect(check).toHaveBeenCalledTimes(1);
  expect(status(a)).toBe("not_answered");
  expect(await world.router.retry(world.cardId, a)).toBe("retried");
  trace.push("retry");
  expect(status(a)).toBe("received");
  bootCheck.resolve(ready);
  // The production scheduler yields to microtasks before its zero-delay timer wakes.
  await flush();
  zeroSleep.resolve();
  await start;
  await world.router.idle();
  const firstRun = trace.indexOf("run");
  console.log("P3", JSON.stringify({ trace, label: status(a) }));
  expect(firstRun).toBeGreaterThan(trace.indexOf("retry"));
  expect(trace.slice(trace.indexOf("retry") + 1, firstRun), "check calls after Retry and before run").toContain(
    "check:fresh",
  );
});

it("P4: stale NotReady write cannot eat a Retry", async () => {
  world.runner.readiness = { ready: false, reason: "offline at boot" };
  const a = postPing(world, "@waiter retry after host returns");
  const { errors: faults, attempt } = oneWriteFault(
    world.kitchen.markNotAnswered.bind(world.kitchen),
    "BEFORE INSERT ON ping_answer WHEN NEW.state = 'not_answered'",
    "P4 terminal insert",
  );
  vi.spyOn(world.kitchen, "markNotAnswered").mockImplementationOnce(attempt);
  await world.router.start();
  await flush();
  expect(faults).toEqual(["P4 terminal insert"]);
  expect(status(a)).toBe("received");
  world.router.notify();
  await flush();
  expect(world.chatStore.waiterLabel(a)).toMatchObject({ status: "not_answered", reason: unavailable });
  const fresh = deferred<typeof ready>();
  const check = vi.spyOn(world.runner, "check").mockReturnValueOnce(fresh.promise);
  expect(await world.router.retry(world.cardId, a)).toBe("retried");
  await flush();
  expect(check).toHaveBeenCalledTimes(1);
  expect(world.judge.pingAnswers()).toEqual([]);
  await advance(firstBackoff);
  const whileChecking = { ...snapshot(), label: world.chatStore.waiterLabel(a) };
  fresh.resolve(ready);
  await world.router.idle();
  const final = { ...snapshot(), label: world.chatStore.waiterLabel(a) };
  console.log("P4", JSON.stringify({ faults, whileChecking, final }));
  expect
    .soft(whileChecking.answers, "stale timer must not recreate terminal row")
    .not.toContainEqual(expect.objectContaining({ state: "not_answered", reason: unavailable }));
  expect(final.label?.status).toBe("replied");
});

it("P5: busy startup recovery never invalidates a live session", async () => {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"));
  const recovery = world.kitchen.recoverAtStart.bind(world.kitchen);
  const attempts: (number | "ok")[] = [];
  vi.spyOn(world.kitchen, "recoverAtStart").mockImplementation((now) => {
    try {
      recovery(now);
      attempts.push("ok");
    } catch (error) {
      attempts.push((error as { errcode: number }).errcode);
      throw error;
    }
  });
  const apply = world.kitchen.applyJudgment.bind(world.kitchen);
  const applied: { id: string; result: string }[] = [];
  vi.spyOn(world.kitchen, "applyJudgment").mockImplementation((input) => {
    const result = apply(input);
    applied.push({ id: input.sessionId, result });
    return result;
  });
  world.runner.holdRun();
  let start: Promise<void>;
  db.exec("BEGIN IMMEDIATE");
  try {
    start = world.router.start();
  } finally {
    db.exec("ROLLBACK");
    db.close();
  }
  expect(attempts).toEqual([5]);
  const a = postPing(world, "@waiter delivered during recovery backoff");
  world.router.notify();
  await flush();
  const beforeRecovery = snapshot();
  await advance(firstBackoff);
  await start;
  const afterRecovery = snapshot();
  world.runner.releaseRun();
  await world.router.idle();
  const final = { ...snapshot(), label: status(a) };
  console.log("P5", JSON.stringify({ attempts, beforeRecovery, afterRecovery, applied, final }));
  expect(attempts).toEqual([5, "ok"]);
  expect(final).toMatchObject({ runs: 1, label: "replied" });
});

it("P6: D48 suppresses an applied judgment archived before posting", async () => {
  const apply = world.kitchen.applyJudgment.bind(world.kitchen);
  let atArchive: (ReturnType<typeof snapshot> & { signalAborted: boolean | undefined }) | undefined;
  vi.spyOn(world.kitchen, "applyJudgment").mockImplementation((input) => {
    const result = apply(input);
    if (result === "applied")
      queueMicrotask(() => {
        const before = snapshot();
        world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString());
        world.router.cardArchived(world.cardId);
        atArchive = { ...before, signalAborted: world.runner.signals[0]?.aborted };
      });
    return result;
  });
  postPing(world, "@waiter archive at commit");
  await world.router.start();
  await world.router.idle();
  const final = {
    ...snapshot(),
    chat: world.chatStore.listEntriesAfter(world.cardId, 0).map(({ authorLogin }) => authorLogin),
  };
  console.log("P6", JSON.stringify({ atArchive, final }));
  expect(atArchive).toMatchObject({ sessions: [{ status: "applied", post_result: null }] });
  // D48: "committed judgment `suppressed`"; no waiter entry may be posted to an archived card.
  expect(final.sessions).toMatchObject([{ status: "applied", failure: null, post_result: "suppressed" }]);
  expect(final.chat).not.toContain("waiter");
});
