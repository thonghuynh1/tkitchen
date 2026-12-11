import type { AgentsBrokenGuard, AgentsCoverage, AgentsSeedOutcome } from "./runner/agents-sim-types.ts";
import { ONE, REQUIRED_SWEEP_FLOORS, ZERO, emptyAgentsCoverage, sumAgentsCoverage } from "./runner/agents-sim-types.ts";
import { TestRunner, expect, it, vi } from "vitest";
import {
  agentsSeedsFromEnv,
  agentsSimRootEmpty,
  agentsTracingEnabled,
  runAgentsSeed,
} from "./runner/agents-plan-runner.ts";
import type { RunnerTestCase } from "vitest";
import { profileSeedCount } from "./runner/seed-profile.ts";

const FAST_SEEDS = 30;
const DEEP_SEEDS = 60;
const FLOOR_MIN_SEEDS = 20;
const REPLAY_SEED = 42;
const BREAK_SEED_COUNT = 12;

interface TraceEntryItem {
  readonly action: string | null;
  readonly state: unknown;
}

interface TraceBucket {
  readonly guardEntries: readonly TraceEntryItem[];
  readonly planEntries: readonly TraceEntryItem[];
}

function defaultSeedCount(): number {
  return profileSeedCount(FAST_SEEDS, DEEP_SEEDS);
}

function breakSeeds(): readonly number[] {
  const seeds: number[] = [];
  for (let seed = ONE; seed <= BREAK_SEED_COUNT; seed += ONE) {
    seeds.push(seed);
  }
  return seeds;
}

function assertArmedFloors(total: Readonly<AgentsCoverage>): void {
  const missed = REQUIRED_SWEEP_FLOORS.filter((key) => total[key] <= ZERO);
  expect(missed).toStrictEqual([]);
}

async function runSeedSequence(
  seeds: readonly number[],
  index: number,
  collected: readonly AgentsSeedOutcome[],
): Promise<readonly AgentsSeedOutcome[]> {
  const seed = seeds[index];
  if (typeof seed !== "number") {
    return collected;
  }
  const outcome = await runAgentsSeed(seed);
  return runSeedSequence(seeds, index + ONE, [...collected, outcome]);
}

function collectTraces(outcomes: readonly AgentsSeedOutcome[], collectTrace: boolean): TraceBucket {
  if (!collectTrace) {
    return { guardEntries: [], planEntries: [] };
  }
  const planEntries = outcomes.flatMap((outcome) =>
    outcome.planTrace.map((step) => ({ action: step.action, state: step.state })),
  );
  const guardEntries = outcomes.flatMap((outcome) =>
    outcome.guardTrace.map((step) => ({ action: step.action, state: step.state })),
  );
  return { guardEntries, planEntries };
}

function summarizeOutcomes(
  outcomes: readonly AgentsSeedOutcome[],
  collectTrace: boolean,
): {
  readonly bucket: TraceBucket;
  readonly failures: readonly string[];
  readonly total: AgentsCoverage;
} {
  const failures = outcomes.flatMap((outcome) => outcome.violations);
  let total = emptyAgentsCoverage();
  for (const outcome of outcomes) {
    total = sumAgentsCoverage(total, outcome.coverage);
  }
  return { bucket: collectTraces(outcomes, collectTrace), failures, total };
}

function attachTracesIfEnabled(collectTrace: boolean, bucket: TraceBucket): void {
  if (!collectTrace) {
    return;
  }
  const task = TestRunner.getCurrentTest<RunnerTestCase>();
  task.meta.dstTraceFiles = { "agents-guard.jsonl": bucket.guardEntries, "agents-plan.jsonl": bucket.planEntries };
}

async function runSweep(): Promise<void> {
  const seeds = agentsSeedsFromEnv(defaultSeedCount());
  const collectTrace = agentsTracingEnabled();
  const outcomes = await runSeedSequence(seeds, ZERO, []);
  const { bucket, failures, total } = summarizeOutcomes(outcomes, collectTrace);
  process.stdout.write(
    `agents-plan DST: seeds=${String(seeds.length)} violations=${String(failures.length)} ${JSON.stringify(total)}\n`,
  );
  attachTracesIfEnabled(collectTrace, bucket);
  expect(failures.join("\n")).toBe("");
  if (seeds.length >= FLOOR_MIN_SEEDS) {
    assertArmedFloors(total);
  }
  expect(agentsSimRootEmpty()).toBe(true);
}

async function verifyReplayDeterminism(): Promise<void> {
  const first = await runAgentsSeed(REPLAY_SEED);
  const second = await runAgentsSeed(REPLAY_SEED);
  expect([first.violations, second.violations]).toStrictEqual([[], []]);
  expect(second.planTrace).toStrictEqual(first.planTrace);
  expect(second.guardTrace).toStrictEqual(first.guardTrace);
  expect(second.coverage).toStrictEqual(first.coverage);
  expect(agentsSimRootEmpty()).toBe(true);
}

async function findBrokenGuardViolations(
  brokenGuard: AgentsBrokenGuard,
  seeds: readonly number[],
  index: number,
): Promise<string> {
  const seed = seeds[index];
  if (typeof seed !== "number") {
    return "";
  }
  const outcome = await runAgentsSeed(seed, { brokenGuard });
  if (outcome.violations.length > ZERO) {
    return outcome.violations.join("\n");
  }
  return findBrokenGuardViolations(brokenGuard, seeds, index + ONE);
}

async function checkOneGuard(
  pair: readonly [AgentsBrokenGuard, string],
  seeds: readonly number[],
): Promise<Readonly<{ readonly caught: boolean; readonly expected: string; readonly guard: AgentsBrokenGuard }>> {
  const [guard, expected] = pair;
  const text = await findBrokenGuardViolations(guard, seeds, ZERO);
  return { caught: text.includes(expected), expected, guard };
}

async function verifyGuardBreaksAreCaught(): Promise<void> {
  const seeds = breakSeeds();
  const checks: readonly (readonly [AgentsBrokenGuard, string])[] = [
    ["allow-blocked-submit", "INV-029"],
    ["allow-paused-claim", "INV-032"],
    ["leak-other-card", "INV-033"],
    ["skip-budget-cap", "INV-034"],
    ["skip-2h-stop", "PRG-007"],
    ["skip-escalation-post", "PRG-006"],
  ];
  const outputs = await Promise.all(checks.map(async (pair) => checkOneGuard(pair, seeds)));
  expect(outputs.filter((item) => !item.caught)).toStrictEqual([]);
  expect(agentsSimRootEmpty()).toBe(true);
}

vi.setConfig({ testTimeout: 300_000 });

it("agents-plan DST holds INV-029..INV-034, PRG-006 and PRG-007 on real SQLite with armed fault floors", async () => {
  expect.hasAssertions();
  await runSweep();
});

it("agents-plan DST replays a single seed deterministically", async () => {
  expect.hasAssertions();
  await verifyReplayDeterminism();
});

it("agents-plan DST catches broken invariant guards", async () => {
  expect.hasAssertions();
  await verifyGuardBreaksAreCaught();
});
