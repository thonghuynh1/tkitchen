import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { BoardTrigger, JudgeDisposition } from "../../triggers/index.ts";
import type { JudgeStore } from "../index.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-01T00:01:00.000Z";
const DEADLINE = "2026-01-01T00:05:00.000Z";

function boardTrigger(key: string, entry: string, seq: number): BoardTrigger {
  return {
    id: key,
    source: "board",
    threads: ["board:card-1"],
    actor: "github:1",
    human: true,
    addressed: "direct",
    at: T0,
    text: "@waiter please look",
    channel: null,
    url: null,
    machine: "m",
    meta: { cardId: "card-1", entryId: entry, seq },
  };
}

function judgeDisposition(triggerKey: string, sessionKey: string, at: string): JudgeDisposition {
  return {
    eventId: triggerKey,
    thread: "board:card-1",
    consumer: "judge",
    filtered: false,
    outcome: "replied",
    outcomeEventId: null,
    ruleId: "judge-v1",
    policyVersion: 1,
    handbacks: [],
    at,
    meta: { judgmentId: sessionKey, tokens: 42, sessionFile: "session.jsonl" },
  };
}

interface World {
  path: string;
  store: KitchenStore;
  judge: JudgeStore;
}

function makeWorld(pings: BoardTrigger[]): World {
  const path = join(mkdtempSync(join(tmpdir(), "tk-judge-store-")), "kitchen.db");
  const store = new KitchenStore(path);
  for (const ping of pings) store.insertEvent(ping);
  const judge: JudgeStore = store;
  return { path, store, judge };
}

function snapshot(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  const parts: string[] = [];
  for (const table of ["judge_hold", "judge_session", "ping_answer", "disposition"]) {
    const found = db.prepare("SELECT * FROM " + table + " ORDER BY 1, 2, 3").all();
    parts.push(table + ":" + JSON.stringify(found));
  }
  db.close();
  return parts.join("\n");
}

describe("judge store in kitchen.db", () => {
  it("takeHold is CAS and releaseHold needs the token", () => {
    const { store, judge } = makeWorld([]);
    expect(judge.takeHold("card-1", "a", T0)).toBe(true);
    expect(judge.takeHold("card-1", "b", T0)).toBe(false);
    expect(judge.takeHold("card-1", "a", T0)).toBe(true);
    judge.releaseHold("card-1", "b");
    expect(judge.takeHold("card-1", "b", T0)).toBe(false);
    judge.releaseHold("card-1", "a");
    expect(judge.takeHold("card-1", "b", T0)).toBe(true);
    store.close();
  });

  it("applyJudgment is fenced and once-only", () => {
    const pings = [boardTrigger("board-1", "entry-1", 1), boardTrigger("board-2", "entry-2", 2)];
    const { store, judge } = makeWorld(pings);
    expect(judge.takeHold("card-1", "tok", T0)).toBe(true);
    judge.startSession({
      id: "s1",
      cardId: "card-1",
      triggerIds: ["board-1", "board-2"],
      startedAt: T0,
      deadlineAt: DEADLINE,
    });
    expect(judge.pingAnswers().map((r) => r.state)).toEqual(["judging", "judging"]);
    const applied = judge.applyJudgment({
      sessionId: "s1",
      token: "tok",
      movesJson: "[]",
      triggerIds: ["board-1", "board-2"],
      dispositions: [judgeDisposition("board-1", "s1", T1), judgeDisposition("board-2", "s1", T1)],
      tokens: 42,
      sessionFile: "session.jsonl",
      now: T1,
    });
    expect(applied).toBe("applied");
    expect(judge.pingAnswers().map((r) => r.state)).toEqual(["judged", "judged"]);
    const dispositions = store.listDispositions({ consumer: "judge" });
    expect(dispositions).toHaveLength(2);
    expect(dispositions[0]?.meta).toEqual({ judgmentId: "s1", tokens: 42, sessionFile: "session.jsonl" });
    expect(judge.takeHold("card-1", "next", T1)).toBe(true);
    judge.releaseHold("card-1", "next");
    const again = judge.applyJudgment({
      sessionId: "s1",
      token: "tok",
      movesJson: "[]",
      triggerIds: ["board-1", "board-2"],
      dispositions: [judgeDisposition("board-1", "s1", T1)],
      tokens: 42,
      sessionFile: "session.jsonl",
      now: T1,
    });
    expect(again).toBe("refused");
    expect(store.listDispositions({ consumer: "judge" })).toHaveLength(2);
    expect(judge.clearNotAnswered("board-1")).toBe(false);
    expect(judge.pingAnswers().map((r) => r.state)).toEqual(["judged", "judged"]);
    expect(judge.unpostedSessions().map((s) => s.id)).toEqual(["s1"]);
    judge.markPosted("s1", "posted", T1);
    expect(judge.unpostedSessions()).toHaveLength(0);
    expect(judge.pingAnswers().map((r) => r.posted)).toEqual([true, true]);
    store.close();
  });

  it("applyJudgment refuses and writes nothing", () => {
    const cases: ((w: World) => void)[] = [
      (w) => {
        w.judge.releaseHold("card-1", "tok");
        expect(w.judge.takeHold("card-1", "other", T0)).toBe(true);
      },
      (w) => {
        w.judge.failSession({ sessionId: "s1", token: "tok", failure: "boom", reason: "error", endedAt: T1 });
      },
      () => undefined,
    ];
    const nows = [T1, T1, "2026-01-01T00:05:00.001Z"];
    cases.forEach((setup, i) => {
      const w = makeWorld([boardTrigger("board-1", "entry-1", 1)]);
      expect(w.judge.takeHold("card-1", "tok", T0)).toBe(true);
      w.judge.startSession({
        id: "s1",
        cardId: "card-1",
        triggerIds: ["board-1"],
        startedAt: T0,
        deadlineAt: DEADLINE,
      });
      setup(w);
      const before = snapshot(w.path);
      const outcome = w.judge.applyJudgment({
        sessionId: "s1",
        token: "tok",
        movesJson: "[]",
        triggerIds: ["board-1"],
        dispositions: [judgeDisposition("board-1", "s1", T1)],
        tokens: 1,
        sessionFile: null,
        now: nows[i] ?? T1,
      });
      expect(outcome).toBe("refused");
      expect(snapshot(w.path)).toBe(before);
      w.store.close();
    });
  });

  it("applyJudgment refuses duplicate or wrong-card dispositions and writes nothing", () => {
    const batches: JudgeDisposition[][] = [
      [judgeDisposition("board-1", "s1", T1), { ...judgeDisposition("board-1", "s1", T1), thread: "board:card-2" }],
      [{ ...judgeDisposition("board-1", "s1", T1), thread: "board:card-2" }],
    ];
    for (const dispositions of batches) {
      const w = makeWorld([boardTrigger("board-1", "entry-1", 1)]);
      expect(w.judge.takeHold("card-1", "tok", T0)).toBe(true);
      w.judge.startSession({
        id: "s1",
        cardId: "card-1",
        triggerIds: ["board-1"],
        startedAt: T0,
        deadlineAt: DEADLINE,
      });
      const before = snapshot(w.path);
      const outcome = w.judge.applyJudgment({
        sessionId: "s1",
        token: "tok",
        movesJson: "[]",
        triggerIds: ["board-1"],
        dispositions,
        tokens: 1,
        sessionFile: null,
        now: T1,
      });
      expect(outcome).toBe("refused");
      expect(snapshot(w.path)).toBe(before);
      w.store.close();
    }
  });

  it("judge writes retry past the busy timeout while another process holds the lock", async () => {
    const w = makeWorld([boardTrigger("board-1", "entry-1", 1)]);
    const dir = dirname(w.path);
    const script = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "triggers",
      "tests",
      "fixtures",
      "judge-lock-holder.mjs",
    );
    const child = spawn(process.execPath, [script, w.path, dir, "7500"], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<number | null>((resolveExit) => {
      child.once("exit", resolveExit);
    });
    const deadline = Date.now() + 15000;
    while (!existsSync(join(dir, "lock-held"))) {
      if (Date.now() > deadline) throw new Error("lock holder did not start: " + stderr);
      await new Promise<void>((resolveWait) => {
        setTimeout(resolveWait, 5);
      });
    }
    expect(w.judge.takeHold("card-1", "tok", T0)).toBe(true);
    expect(await exited).toBe(0);
    w.store.close();
  }, 30000);

  it("unpostedSessions rows expose postOutcome", () => {
    const w = makeWorld([boardTrigger("board-1", "entry-1", 1)]);
    expect(w.judge.takeHold("card-1", "tok", T0)).toBe(true);
    w.judge.startSession({ id: "s1", cardId: "card-1", triggerIds: ["board-1"], startedAt: T0, deadlineAt: DEADLINE });
    expect(
      w.judge.applyJudgment({
        sessionId: "s1",
        token: "tok",
        movesJson: "[]",
        triggerIds: ["board-1"],
        dispositions: [judgeDisposition("board-1", "s1", T1)],
        tokens: 1,
        sessionFile: null,
        now: T1,
      }),
    ).toBe("applied");
    const rows = w.judge.unpostedSessions();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.postOutcome).toBeNull();
    w.judge.markPosted("s1", "posted", T1);
    expect(w.judge.unpostedSessions()).toHaveLength(0);
    w.store.close();
  });

  it("failSession, markNotAnswered, recoverAtStart, abandonRunning", () => {
    const pings = [boardTrigger("board-1", "entry-1", 1), boardTrigger("board-2", "entry-2", 2)];
    const w = makeWorld(pings);
    expect(w.judge.takeHold("card-1", "tok", T0)).toBe(true);
    w.judge.startSession({ id: "s1", cardId: "card-1", triggerIds: ["board-1"], startedAt: T0, deadlineAt: DEADLINE });
    w.judge.failSession({ sessionId: "s1", token: "other", failure: "boom", reason: "error", endedAt: T1 });
    expect(w.judge.pingAnswers()).toMatchObject([{ triggerId: "board-1", state: "not_answered", reason: "error" }]);
    expect(w.judge.takeHold("card-1", "third", T1)).toBe(false);
    w.judge.releaseHold("card-1", "tok");
    expect(w.judge.takeHold("card-1", "third", T1)).toBe(true);
    w.judge.releaseHold("card-1", "third");

    w.judge.markNotAnswered({ triggerIds: ["board-2"], cardId: "card-1", reason: "no-session" });
    expect(w.judge.startsSince("card-1", T0)).toBe(1);
    expect(w.judge.clearNotAnswered("board-2")).toBe(true);
    expect(w.judge.eligiblePings().map((t) => t.id)).toEqual(["board-2"]);

    expect(w.judge.takeHold("card-1", "tok2", T0)).toBe(true);
    w.judge.startSession({ id: "s2", cardId: "card-1", triggerIds: ["board-2"], startedAt: T0, deadlineAt: DEADLINE });
    w.judge.failSession({ sessionId: "s2", token: "tok2", failure: "boom", reason: "error", endedAt: T1 });
    expect(w.judge.takeHold("card-1", "tok2", T1)).toBe(true);
    w.judge.releaseHold("card-1", "tok2");
    expect(w.judge.clearNotAnswered("board-2")).toBe(true);
    expect(w.judge.takeHold("card-1", "tok2", T0)).toBe(true);
    w.judge.startSession({ id: "s2r", cardId: "card-1", triggerIds: ["board-2"], startedAt: T0, deadlineAt: DEADLINE });
    w.judge.markNotAnswered({ triggerIds: ["board-1"], cardId: "card-1", reason: "error" });
    w.judge.recoverAtStart(T1);
    expect(w.judge.takeHold("card-1", "after", T1)).toBe(true);
    w.judge.releaseHold("card-1", "after");
    expect(w.judge.eligiblePings().map((t) => t.id)).toEqual(["board-2"]);
    expect(w.judge.pingAnswers()).toMatchObject([{ triggerId: "board-1", state: "not_answered", reason: "error" }]);
    const db = new DatabaseSync(w.path, { readOnly: true });
    const failed = db.prepare("SELECT status, failure FROM judge_session WHERE id = 's2r'").all();
    expect(JSON.stringify(failed)).toContain("board restarted");
    db.close();

    expect(w.judge.takeHold("card-1", "tok3", T0)).toBe(true);
    w.judge.startSession({ id: "s3", cardId: "card-1", triggerIds: ["board-2"], startedAt: T0, deadlineAt: DEADLINE });
    w.judge.abandonRunning(["s3"], T1);
    expect(w.judge.eligiblePings().map((t) => t.id)).toEqual(["board-2"]);
    expect(w.judge.takeHold("card-1", "after2", T1)).toBe(true);
    w.store.close();
  });
});
