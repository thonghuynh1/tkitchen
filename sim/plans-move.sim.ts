import type { DispatchCoverage, DispatchSeedOptions } from "./runner/plans-dispatch-options.ts";
import type { DispatcherStore, RunLauncher } from "../modules/dispatcher/index.ts";
import { expect, it, vi } from "vitest";
import { plansSeedsFromEnv, plansSimRootEmpty } from "./runner/plans-runner.ts";
import { emptyCoverage } from "./runner/plans-dispatch-options.ts";
import { runDispatchSeed } from "./runner/plans-dispatch-runner.ts";
import { runMoveSeed } from "./runner/plans-move-runner.ts";

const DEFAULT_SEEDS = 50;
const BREAK_SEED = 42;
const BREAK_AT_OP = 3;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const BREAK_SEEDS: readonly number[] = [BREAK_SEED, BREAK_SEED + ONE, BREAK_SEED + TWO, BREAK_SEED + THREE];
const OVER_CAP_MAX_RUNS = 3;
const ZERO = 0;

function verifySweep(): void {
  const seeds = plansSeedsFromEnv(DEFAULT_SEEDS);
  const failures: string[] = [];
  for (const seed of seeds) {
    failures.push(...runMoveSeed(seed));
  }
  process.stdout.write(`plans-move DST: seeds=${String(seeds.length)} violations=${String(failures.length)}\n`);
  expect(failures.join("\n")).toBe("");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyRelaxedScopeIsCaught(): void {
  const relaxed = runMoveSeed(BREAK_SEED, {
    shapeToken: (input) => ({ planId: input.planId, token: input.token }),
  });
  expect(relaxed.join("\n")).toContain("INV-024");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyExceptionRemovesDirectory(): void {
  expect(() =>
    runMoveSeed(BREAK_SEED, {
      beforeOp: (opIndex) => {
        if (opIndex === BREAK_AT_OP) {
          throw new Error("injected operation failure");
        }
        return opIndex;
      },
    }),
  ).toThrow("injected operation failure");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyCloseFaultStillClosesAndRemoves(): void {
  expect(() =>
    runMoveSeed(BREAK_SEED, {
      afterRawClose: () => {
        throw new Error("injected close failure");
      },
    }),
  ).toThrow("injected close failure");
  expect(plansSimRootEmpty()).toBe(true);
}

function delegateStore(store: DispatcherStore, over: Partial<DispatcherStore>): DispatcherStore {
  return {
    claimNextWork: (input) => store.claimNextWork(input),
    failOrphanedRuns: (at) => store.failOrphanedRuns(at),
    finishRun: (input) => store.finishRun(input),
    listActiveRuns: () => store.listActiveRuns(),
    listRunsToAnnounce: () => store.listRunsToAnnounce(),
    load: (id) => store.load(id),
    markTriggerEmitted: (id, at) => store.markTriggerEmitted(id, at),
    recordRunHandle: (id, handle) => store.recordRunHandle(id, handle),
    ...over,
  };
}

function sumCoverage(total: Readonly<DispatchCoverage>, part: Readonly<DispatchCoverage>): DispatchCoverage {
  return {
    capReached: total.capReached + part.capReached,
    concurrentRounds: total.concurrentRounds + part.concurrentRounds,
    finishedClean: total.finishedClean + part.finishedClean,
    finishedConcern: total.finishedConcern + part.finishedConcern,
    killed: total.killed + part.killed,
    launchFailures: total.launchFailures + part.launchFailures,
    restarts: total.restarts + part.restarts,
  };
}

function assertPositiveCoverage(total: Readonly<DispatchCoverage>): void {
  for (const [name, count] of Object.entries(total)) {
    expect(count, `coverage ${name}`).toBeGreaterThan(ZERO);
  }
}

async function verifyDispatchSweep(): Promise<void> {
  const seeds = plansSeedsFromEnv(DEFAULT_SEEDS);
  const runs = await Promise.all(seeds.map(async (seed) => runDispatchSeed(seed)));
  const failures = runs.flatMap((run) => run.violations);
  let total = emptyCoverage();
  for (const run of runs) {
    total = sumCoverage(total, run.coverage);
  }
  process.stdout.write(
    `plans-move dispatcher DST: seeds=${String(seeds.length)} violations=${String(failures.length)} ${JSON.stringify(total)}\n`,
  );
  expect(failures.join("\n")).toBe("");
  assertPositiveCoverage(total);
  expect(plansSimRootEmpty()).toBe(true);
}

async function violationsWith(options: Partial<DispatchSeedOptions>): Promise<string> {
  const runs = await Promise.all(BREAK_SEEDS.map(async (seed) => runDispatchSeed(seed, options)));
  return runs.flatMap((run) => run.violations).join("\n");
}

function blindLauncher(launcher: RunLauncher): RunLauncher {
  return {
    checkRun: async () => "running",
    startRun: async (spec) => launcher.startRun(spec),
  };
}

async function verifyDispatchGuardBreaksAreCaught(): Promise<void> {
  await expect(violationsWith({ dispatcherMaxRuns: OVER_CAP_MAX_RUNS })).resolves.toContain("INV-023");
  await expect(
    violationsWith({ shapeStore: (store) => delegateStore(store, { failOrphanedRuns: () => [] }) }),
  ).resolves.toContain("INV-026");
  await expect(violationsWith({ shapeLauncher: blindLauncher })).resolves.toContain("PRG-005");
  expect(plansSimRootEmpty()).toBe(true);
}

vi.setConfig({ testTimeout: 300_000 });

it("plans-move DST holds INV-023, INV-024 and INV-026 on real SQLite", () => {
  expect.hasAssertions();
  verifySweep();
});

it("plans-move DST fails when the role and step guard is relaxed", () => {
  expect.hasAssertions();
  verifyRelaxedScopeIsCaught();
});

it("plans-move DST removes its seed directory when an operation throws", () => {
  expect.hasAssertions();
  verifyExceptionRemovesDirectory();
});

it("plans-move DST closes both connections and removes its directory when a close throws", () => {
  expect.hasAssertions();
  verifyCloseFaultStillClosesAndRemoves();
});

it("plans-move dispatcher DST holds INV-023, INV-026, INV-027 and PRG-005 with a fake launcher", async () => {
  expect.hasAssertions();
  await verifyDispatchSweep();
});

it("plans-move dispatcher DST fails when the cap, the startup sweep or the follow check is broken", async () => {
  expect.hasAssertions();
  await verifyDispatchGuardBreaksAreCaught();
});
