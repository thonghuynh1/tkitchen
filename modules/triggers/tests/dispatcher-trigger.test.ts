import type { DispatcherTrigger, GitTrigger } from "../index.ts";
import type { PlanId, RunId, WorkId } from "../../plans/index.ts";
import { baseMovedTrigger, parseTriggerMeta, runFinishedTrigger, runFinishedTriggerId } from "../index.ts";
import { expect, it } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import { KitchenStore } from "../adapters.ts";
import { isCardId } from "../../cards/index.ts";

const { mkdtemp, rm } = process.getBuiltinModule("node:fs/promises");
const { tmpdir } = process.getBuiltinModule("node:os");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

const AT = "2026-01-01T00:00:00.000Z";
const BAD_CARD = 42;
const CLEANUP_RETRIES = 3;
const HASH_LENGTH = 40;
const NONE = 0;
const ONE = 1;

interface Sandbox {
  readonly dbPath: string;
  readonly store: Readonly<KitchenStore>;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function workId(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in test");
  }
  return value;
}

function runId(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in test");
  }
  return value;
}

const CARD = cardId("card-0001");
const PLAN = planId("plan-0001");
const RUN = runId("run-0001");
const WORK = workId("work-0001");

async function withStore(run: (sandbox: Sandbox) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(`${tmpdir()}/tk-dispatcher-`);
  const dbPath = `${dir}/kitchen.db`;
  const store = new KitchenStore(dbPath);
  try {
    await run({ dbPath, store });
  } finally {
    store.close();
    await rm(dir, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true });
  }
}

function gitTrigger(): GitTrigger {
  return baseMovedTrigger({
    at: AT,
    base: "C",
    children: ["B"],
    machine: "m",
    newHead: "a".repeat(HASH_LENGTH),
    oldHead: "0".repeat(HASH_LENGTH),
    repo: "x",
  });
}

function finished(): DispatcherTrigger {
  return runFinishedTrigger({
    at: AT,
    cardId: CARD,
    concern: null,
    machine: "m",
    outcome: "clean",
    planId: PLAN,
    role: "implementer",
    runId: RUN,
    stepKey: "alpha",
    workId: WORK,
  });
}

function insertRaw(
  dbPath: string,
  record: { readonly key: string; readonly meta: string; readonly seq: number; readonly source: string },
): void {
  const db = new DatabaseSync(dbPath);
  db.prepare(
    "INSERT INTO event (id, seq, source, threads, actor, human, addressed, at, text, channel, url, machine, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(record.key, record.seq, record.source, "[]", "dispatcher", NONE, null, AT, null, null, null, "m", record.meta);
  db.close();
}

function firstOf<Value>(items: readonly Value[]): Value {
  const item = items[NONE];
  if (items.length === NONE || item === null || typeof item !== "object") {
    throw new Error("expected a first item in test");
  }
  return item;
}

function expectRoundTrip(store: Readonly<KitchenStore>): void {
  const trigger = finished();
  expect(trigger.id).toBe(runFinishedTriggerId(RUN));
  expect(trigger.threads).toStrictEqual(["board:card-0001"]);
  expect(trigger.actor).toBe("dispatcher");
  expect(trigger.human).toBe(false);
  store.insertEvent(trigger);
  store.insertEvent(trigger);
  expect(store.countRows("event")).toBe(ONE);
}

function expectListed(store: Readonly<KitchenStore>): void {
  const listed = store.listTriggers({ source: "dispatcher" });
  expect(listed).toHaveLength(ONE);
  expect(firstOf(listed)).toStrictEqual(finished());
  expect(store.listTriggers()).toHaveLength(ONE);
}

function expectGitUnchanged(store: Readonly<KitchenStore>): void {
  store.insertEvent(gitTrigger());
  const gitBefore = store.listTriggers({ source: "git" });
  const rowsBefore = store.exportRowsAfter(NONE);
  store.insertEvent(finished());
  expect(store.listTriggers({ source: "git" })).toStrictEqual(gitBefore);
  expect(store.exportRowsAfter(NONE)).toStrictEqual(rowsBefore);
  expect(store.exportRowsAfter(NONE)).toHaveLength(gitBefore.length);
}

function expectBadOutcomeMeta(): void {
  expect(() =>
    parseTriggerMeta(
      "dispatcher",
      JSON.stringify({
        cardId: "card-0001",
        concern: null,
        outcome: "unknown",
        planId: "plan-0001",
        role: "implementer",
        runId: "run-0001",
        stepKey: null,
        workId: "work-0001",
      }),
    ),
  ).toThrow("bad event meta");
}

it(
  "dispatcher triggers round-trip through KitchenStore and dedupe on INSERT OR IGNORE",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withStore((sandbox) => {
      expectRoundTrip(sandbox.store);
      expectListed(sandbox.store);
    });
  },
);

it("dispatcher triggers leave git-only readers unchanged", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStore((sandbox) => {
    expectGitUnchanged(sandbox.store);
  });
});

it("rejects bad dispatcher meta", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  expect(() => parseTriggerMeta("dispatcher", JSON.stringify({ cardId: "card-0001" }))).toThrow("bad event meta");
  expectBadOutcomeMeta();
  await withStore((sandbox) => {
    insertRaw(sandbox.dbPath, {
      key: "dispatcher-bad",
      meta: JSON.stringify({ cardId: BAD_CARD }),
      seq: ONE,
      source: "dispatcher",
    });
    expect(() => sandbox.store.listTriggers()).toThrow("bad event meta");
  });
});
