import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addCard, closeWorld, judgeRows, makeWorld, postPing,
} from "../../../../../modules/judge/tests/router-world.ts";
import type { World } from "../../../../../modules/judge/tests/router-world.ts";
import type { ChatEntryId } from "../../../../../modules/chat/index.ts";

let world: World;
beforeEach(() => { world = makeWorld(); });
afterEach(() => closeWorld(world));

const deadlineMs = 300_000;
async function flush(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}
async function advance(ms: number): Promise<void> {
  world.clock.advance(ms);
  world.clock.fireTimers();
  await flush();
}
async function recoveryWindow(): Promise<void> {
  for (const delay of [1000, 2000, 4000, 8000, 30_000, deadlineMs, 30_000]) await advance(delay);
}
function observed(id: ChatEntryId) {
  const { holds, sessions } = judgeRows(world);
  return {
    label: world.chatStore.waiterLabel(id),
    answers: world.judge.pingAnswers().map(({ state, reason }) => ({ state, reason })),
    holds: holds.length,
    sessions: sessions.map(({ status, failure }) => ({ status, failure })),
    eligible: world.judge.eligiblePings().length,
    dispositions: world.kitchen.listDispositions({ consumer: "judge" }).length,
    runs: world.runner.calls.length,
  };
}
function terminal(status: string | undefined): boolean {
  return status === "replied" || status === "not_answered";
}

it.each(["deadline", "archive"])("R1: %s grace does not free the slot while A still runs", async (why) => {
  const run = world.runner.run.bind(world.runner);
  let aSettled = false;
  vi.spyOn(world.runner, "run").mockImplementationOnce(async (...args) => {
    try { return await run(...args); } finally { aSettled = true; }
  });
  world.runner.holdRun();
  const a = postPing(world, "@waiter A");
  await world.router.start();
  const b = postPing(world, "@waiter B", null, addCard(world));
  world.router.notify();
  await flush();
  expect(world.runner.calls).toHaveLength(1);
  if (why === "deadline") await advance(deadlineMs);
  else {
    world.cardStore.archiveCard(world.cardId, world.clock.now().toISOString());
    world.router.cardArchived(world.cardId);
    await flush();
  }
  expect(world.runner.signals[0]?.aborted).toBe(true);
  expect(world.chatStore.waiterLabel(b)?.status).toBe("received");
  await advance(10_001);
  const state = {
    aSettled, runs: world.runner.calls.length, aborted: world.runner.signals[0]?.aborted,
    aState: world.judge.pingAnswers()[0]?.state, aLabel: world.chatStore.waiterLabel(a)?.status,
    bLabel: world.chatStore.waiterLabel(b)?.status,
  };
  console.log(`R1 ${why}`, JSON.stringify(state));
  world.runner.releaseRun();
  await world.router.idle();
  expect(state.aSettled).toBe(false);
  expect(state.runs).toBe(1);
});

it("R2: Retry rechecks readiness after model failure", async () => {
  const check = vi.spyOn(world.runner, "check");
  world.runner.fault = "error";
  const ping = postPing(world, "@waiter retry");
  await world.router.start();
  await world.router.idle();
  expect(observed(ping)).toMatchObject({
    label: { status: "not_answered", reason: "waiter error" }, runs: 1,
  });
  expect(check).toHaveBeenCalledTimes(1);
  world.runner.readiness = { ready: false, reason: "model is unavailable" };
  world.runner.fault = null;
  expect(await world.router.retry(world.cardId, ping)).toBe("retried");
  await world.router.idle();
  const state = { checks: check.mock.calls.length, ...observed(ping), logs: world.logs };
  console.log("R2", JSON.stringify(state));
  expect(state).toMatchObject({
    checks: 2, runs: 1, label: { status: "not_answered", reason: "no waiter on this host" },
  });
});

// The external SQLite writer is real; zero busy timeout just avoids a 5s wait in this test.
function boardLock() {
  const db = new DatabaseSync(world.boardPath);
  const chatDb = Reflect.get(world.chatStore, "db") as DatabaseSync;
  chatDb.exec("PRAGMA busy_timeout = 0");
  return db;
}

it.each(["model-error", "not-ready"])("R4: %s label recovers after one real SQLITE_BUSY", async (branch) => {
  const db = boardLock();
  const ping = postPing(world, "@waiter project failure");
  const attempted: number[] = [];
  const setAnswer = world.chatStore.setAnswer.bind(world.chatStore);
  vi.spyOn(world.chatStore, "setAnswer").mockImplementation((id, answer, reason) => {
    if (answer !== "not_answered" || attempted.length > 0) return setAnswer(id, answer, reason);
    db.exec("BEGIN IMMEDIATE");
    try {
      return setAnswer(id, answer, reason);
    } catch (error) {
      attempted.push((error as { errcode: number }).errcode);
      throw error;
    } finally {
      db.exec("ROLLBACK");
    }
  });
  try {
    if (branch === "not-ready") world.runner.readiness = { ready: false, reason: "offline" };
    else world.runner.fault = "error";
    await world.router.start();
    await flush();
    expect(attempted).toEqual([5]);
    expect(observed(ping).answers).toMatchObject([{ state: "not_answered" }]);
    await recoveryWindow();
    const without = observed(ping);
    world.router.notify();
    await flush();
    await recoveryWindow();
    const withOne = observed(ping);
    console.log(`R4 ${branch}`, JSON.stringify({ sqliteErrcodes: attempted, without, withOne }));
    expect.soft(without.label?.status, "without notify").toBe("not_answered");
    expect.soft(withOne.label?.status, "with one more notify").toBe("not_answered");
  } finally { db.close(); }
});

it("R5: stale start-compensation timer cannot erase replied", async () => {
  const db = boardLock();
  const delays = vi.spyOn(world.clock, "sleep");
  const setAnswer = world.chatStore.setAnswer.bind(world.chatStore);
  const resets: (number | "ok")[] = [];
  const holdsOnFailure: number[] = [];
  vi.spyOn(world.kitchen, "startSession").mockImplementationOnce(() => {
    holdsOnFailure.push(judgeRows(world).holds.length);
    db.exec("BEGIN IMMEDIATE");
    throw new Error("one-shot startSession failure");
  });
  vi.spyOn(world.chatStore, "setAnswer").mockImplementation((id, answer, reason) => {
    if (answer !== null) return setAnswer(id, answer, reason);
    if (resets.length !== 0) {
      const rev = setAnswer(id, answer, reason);
      resets.push("ok");
      return rev;
    }
    try { return setAnswer(id, answer, reason); }
    catch (error) { resets.push((error as { errcode: number }).errcode); throw error; }
    finally { db.exec("ROLLBACK"); }
  });
  try {
    await world.router.start();
    const ping = postPing(world, "@waiter compensate");
    world.router.notify();
    await flush();
    expect(holdsOnFailure).toEqual([1]);
    expect(resets).toEqual([5]);
    expect(delays).toHaveBeenCalledWith(1000);
    const failedStart = observed(ping);
    expect(failedStart).toMatchObject({ holds: 0, runs: 0, label: { status: "thinking" } });
    world.router.notify();
    await world.router.idle();
    const beforeTimer = observed(ping);
    expect(beforeTimer.label?.status).toBe("replied");
    await advance(1000);
    const afterTimer = observed(ping);
    console.log("R5", JSON.stringify({ resets, failedStart, beforeTimer, afterTimer }));
    expect(afterTimer.label?.status).toBe("replied");
  } finally { db.close(); }
});

it.each(["takeHold", "applyJudgment"] as const)("R6: transient %s failure self-recovers", async (method) => {
  const db = new DatabaseSync(join(world.dir, "kitchen.db"));
  const inject = method === "takeHold" ? "BEFORE INSERT ON judge_hold" : "BEFORE UPDATE OF status ON judge_session WHEN NEW.status = 'applied'";
  db.exec(`CREATE TRIGGER one_fault ${inject} BEGIN SELECT RAISE(ABORT, 'probe one-shot fault'); END`);
  const errors: string[] = [];
  function capture<T>(op: () => T): T {
    try { return op(); }
    catch (error) {
      errors.push((error as Error).message);
      db.exec("DROP TRIGGER one_fault");
      throw error;
    }
  }
  if (method === "takeHold") {
    const takeHold = world.kitchen.takeHold.bind(world.kitchen);
    vi.spyOn(world.kitchen, "takeHold").mockImplementationOnce((...args) => capture(() => takeHold(...args)));
  } else {
    const apply = world.kitchen.applyJudgment.bind(world.kitchen);
    vi.spyOn(world.kitchen, "applyJudgment").mockImplementationOnce((args) => capture(() => apply(args)));
  }
  try {
    const ping = postPing(world, "@waiter recover");
    await world.router.start();
    await flush();
    expect(errors).toEqual(["probe one-shot fault"]);
    await recoveryWindow();
    const state = { errors, slots: world.router.sessionSlots().length, ...observed(ping) };
    console.log(`R6 ${method}`, JSON.stringify(state));
    expect(terminal(state.label?.status)).toBe(true);
  } finally { db.close(); }
});
