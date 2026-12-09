import { NORMAL_OPS, prepareOp } from "./plans-ops.ts";
import { ONE, PLAN, ZERO, openPlan } from "./plans-fixture.ts";
import type { PlansSeedRun, PlansViolation, StoreIndex } from "./plans-state.ts";
import { runsSnapshot, seedDirectory, snapshot, tryRemove } from "./plans-storage.ts";
import { CrashError } from "../faults/crash.ts";
import { RACE_OPS } from "./plans-races.ts";
import { SeedState } from "./plans-state.ts";
import { checkInvariants } from "./plans-invariants.ts";
import { driveToClosed } from "./plans-drive.ts";

const OP_COUNT = 40;
const DEFAULT_SEED_COUNT = 300;
const DECIMAL = 10;
const OPS = [
  "open",
  "saveFresh",
  "saveFresh",
  "saveStale",
  "submit",
  "approve",
  "reject",
  "handOver",
  "question",
  "answer",
  "validate",
  "forceSubmit",
  "decide",
  "skip",
  "closeOwner",
  "closeRouter",
  "stepStart",
  "stepSubmit",
  "stepReview",
  "stepVerdict",
  "stepFeedback",
  "stepRework",
  "stepMerged",
  "stepFail",
  "stepRelease",
  "stepRetry",
  "raceSave",
  "raceStep",
  "busyWrite",
] as const satisfies readonly (NormalOp | RaceOp)[];

type NormalOp = keyof typeof NORMAL_OPS;
type RaceOp = keyof typeof RACE_OPS;
type Failure = Readonly<Omit<PlansSeedRun, "coverage" | "violations">> & {
  readonly violations: readonly PlansViolation[];
};

function isRace(op: NormalOp | RaceOp): op is RaceOp {
  return op in RACE_OPS;
}

function runArmed(state: Readonly<SeedState>, index: StoreIndex, run: () => void): void {
  state.armCrash();
  try {
    run();
  } catch (error) {
    if (!(error instanceof CrashError)) {
      throw error;
    }
    state.reopen(index);
  } finally {
    state.disarmCrash();
  }
}

function attemptNormal(state: Readonly<SeedState>, op: NormalOp): boolean {
  const { index, store } = state.pickStore();
  const move = { stale: false };
  const context = prepareOp(state, store, () => {
    move.stale = true;
  });
  runArmed(state, index, () => {
    NORMAL_OPS[op](context);
  });
  return move.stale;
}

function checkStaleStep(state: Readonly<SeedState>, before: string): void {
  if (snapshot(state.reader) !== before) {
    state.note("INV-021", "a stale step write changed rows");
  }
}

function capturePrior(
  state: Readonly<SeedState>,
  op: NormalOp | RaceOp,
): { readonly before: string; readonly beforeRuns: string } {
  let before = "";
  if (op === "saveStale" || op.startsWith("step")) {
    before = snapshot(state.reader);
  }
  let beforeRuns = "";
  if (op === "saveFresh") {
    beforeRuns = runsSnapshot(state.reader);
  }
  return { before, beforeRuns };
}

function runOp(state: Readonly<SeedState>, op: NormalOp | RaceOp): void {
  state.begin(op);
  const prior = capturePrior(state, op);
  if (isRace(op)) {
    RACE_OPS[op](state);
  } else if (attemptNormal(state, op)) {
    checkStaleStep(state, prior.before);
  }
  checkInvariants(state, prior, op);
}

function runSchedule(state: Readonly<SeedState>): void {
  openPlan(state.at(ZERO), PLAN);
  for (let index = ZERO; index < OP_COUNT; index += ONE) {
    runOp(state, OPS[state.rng.nextInt(OPS.length)] ?? "open");
  }
  driveToClosed(state);
}

function runPlansSeed(seed: number): PlansSeedRun {
  const { dbPath, dir } = seedDirectory(seed);
  const state = new SeedState(seed, dbPath);
  try {
    runSchedule(state);
  } finally {
    state.close();
    tryRemove(dir);
  }
  return state.summarize();
}

function seedError(name: "DST_SEED" | "DST_SEEDS", value: string): Error {
  return new Error(`invalid ${name}: ${value}`);
}

function singleSeed(raw: string): number[] {
  const parsed = Number.parseInt(raw.trim(), DECIMAL);
  if (!Number.isFinite(parsed)) {
    throw seedError("DST_SEED", raw);
  }
  return [parsed];
}

function seedCount(raw: string, defaultCount: number): number {
  if (raw.trim() === "") {
    return defaultCount;
  }
  return Number.parseInt(raw.trim(), DECIMAL);
}

function seedRange(count: number): number[] {
  const seeds: number[] = [];
  for (let seed = ONE; seed <= count; seed += ONE) {
    seeds.push(seed);
  }
  return seeds;
}

function seedsFromCount(rawCount: NodeJS.ProcessEnv[string], defaultCount: number): number[] {
  const count = seedCount(rawCount ?? "", defaultCount);
  if (!Number.isFinite(count) || count <= ZERO) {
    throw seedError("DST_SEEDS", String(rawCount));
  }
  return seedRange(count);
}

function plansSeedsFromEnv(defaultCount = DEFAULT_SEED_COUNT): number[] {
  const { env } = process;
  const single = env["DST_SEED"] ?? "";
  if (single.trim() !== "") {
    return singleSeed(single);
  }
  return seedsFromCount(env["DST_SEEDS"], defaultCount);
}

function formatPlansFailure(run: Failure): string {
  const lines = [`DST_SEED=${String(run.seed)} failed (${String(run.violations.length)} violations)`];
  for (const violation of run.violations) {
    lines.push(
      `  step=${String(violation.stepIndex)} [${violation.invariantId}] ${violation.action}: ${violation.detail}`,
    );
  }
  return lines.join("\n");
}

export { formatPlansFailure, plansSeedsFromEnv, runPlansSeed };
export type { PlansCoverage, PlansSeedRun, PlansViolation, RaceKind } from "./plans-state.ts";
export { plansSimRootEmpty } from "./plans-storage.ts";
