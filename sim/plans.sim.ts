import { expect, it, vi } from "vitest";
import { formatPlansFailure, plansSeedsFromEnv, plansSimRootEmpty, runPlansSeed } from "./runner/plans-runner.ts";
import { planningTrace, writeRunningTrace } from "./runner/plans-trace.ts";
import { profileSeedCount } from "./runner/seed-profile.ts";
import { stopLockHolder } from "./runner/plans-contention.ts";

const { env } = process.getBuiltinModule("node:process");
const ZERO = 0;
const COVERAGE_FLOOR_SEEDS = 30;
const FAST_SEEDS = 60;
const DEEP_SEEDS = 300;
const DEFAULT_TRACE_SEED = 7;
const DECIMAL = 10;

interface Sweep {
  readonly failures: string[];
  readonly crashPoints: Record<string, number>;
  readonly races: Record<string, number>;
}

function combine(
  counts: Readonly<Record<string, number>>,
  hits: Readonly<Record<string, number>>,
): Record<string, number> {
  const combined = { ...counts };
  for (const [name, count] of Object.entries(hits)) {
    combined[name] = (combined[name] ?? ZERO) + count;
  }
  return combined;
}

function runSweep(seeds: readonly number[]): Sweep {
  const failures: string[] = [];
  let crashPoints: Record<string, number> = {};
  let races: Record<string, number> = {};
  for (const seed of seeds) {
    const run = runPlansSeed(seed);
    crashPoints = combine(crashPoints, run.coverage.crashPoints);
    races = combine(races, run.coverage.races);
    if (run.violations.length > ZERO) {
      failures.push(formatPlansFailure(run));
    }
  }
  return { crashPoints, failures, races };
}

function checkCoverage(
  seeds: readonly number[],
  counts: Readonly<Record<string, number>>,
  names: readonly string[],
): void {
  if (seeds.length < COVERAGE_FLOOR_SEEDS) {
    return;
  }
  for (const name of names) {
    expect(counts[name] ?? ZERO, `${name} never hit`).toBeGreaterThan(ZERO);
  }
}

function verifySweep(): void {
  const seeds = plansSeedsFromEnv(profileSeedCount(FAST_SEEDS, DEEP_SEEDS));
  const { crashPoints, failures, races } = runSweep(seeds);
  process.stdout.write(
    `plans DST: seeds=${String(seeds.length)} violations=${String(failures.length)} crashPoints=${JSON.stringify(
      crashPoints,
    )} races=${JSON.stringify(races)}\n`,
  );
  expect(failures.join("\n")).toBe("");
  checkCoverage(seeds, crashPoints, ["after-begin", "before-commit", "after-commit"]);
  checkCoverage(seeds, races, ["staleSnapshotSave", "sameVersionStepRace", "busyFromOtherConnection"]);
  expect(plansSimRootEmpty()).toBe(true);
}

function traceSeed(): number {
  const parsed = Number.parseInt(env["DST_SEED"] ?? String(DEFAULT_TRACE_SEED), DECIMAL);
  if (Number.isFinite(parsed)) {
    return parsed;
  }
  return DEFAULT_TRACE_SEED;
}

function scenario(traceOut: string): (record: (trace: Readonly<ReturnType<typeof planningTrace>>) => void) => void {
  if (!traceOut) {
    return verifySweep;
  }
  return (record) => {
    const seed = traceSeed();
    const trace = planningTrace(seed);
    record(trace);
    writeRunningTrace(`${traceOut}.run.jsonl`, seed);
    expect(trace.length).toBeGreaterThan(ZERO);
  };
}

vi.setConfig({ testTimeout: 300_000 });

const verify = scenario((env["DST_TRACE_OUT"] ?? "").trim());

it("plans DST holds INV-016..022 and PRG-004 across crashes on real SQLite", async ({
  task,
}: {
  readonly task: { readonly meta: Readonly<object> };
}) => {
  expect.hasAssertions();
  try {
    verify((trace) => {
      Object.assign(task.meta, { dstTrace: trace });
    });
  } finally {
    await stopLockHolder();
  }
});
