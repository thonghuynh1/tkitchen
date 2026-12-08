import type { DispatcherStore, RunLauncher } from "../../modules/dispatcher/index.ts";
import type { WorkRole } from "../../modules/plans/index.ts";

interface DispatchSeedOptions {
  readonly dispatcherMaxRuns: number;
  readonly shapeLauncher: (launcher: RunLauncher) => RunLauncher;
  readonly shapeStore: (store: DispatcherStore) => DispatcherStore;
}

interface DispatchCoverage {
  capReached: number;
  concurrentRounds: number;
  finishedClean: number;
  finishedConcern: number;
  killed: number;
  launchFailures: number;
  restarts: number;
}

interface SeedInit {
  readonly dbPath: string;
  readonly dir: string;
  readonly options: DispatchSeedOptions;
  readonly seed: number;
}

const DISPATCH_MAX_RUNS = 2;
const ONE = 1;
const ZERO = 0;
const BASE_MS = Date.parse("2026-12-09T00:00:00.000Z");
const STEP_MS = 1000;
const OPS_PER_SEED = 40;
const FAULT_ODDS = 0.2;
const ROLES: readonly WorkRole[] = ["implementer", "reviewer", "planner"];
const OP_KINDS = [
  "enqueue",
  "enqueue",
  "round",
  "round",
  "concurrentRounds",
  "hold",
  "tkStart",
  "finishClean",
  "finishConcern",
  "kill",
  "restart",
  "toggleLaunchFault",
] as const;

type DispatchOp = (typeof OP_KINDS)[number];

const DEFAULT_DISPATCH_OPTIONS: DispatchSeedOptions = {
  dispatcherMaxRuns: DISPATCH_MAX_RUNS,
  shapeLauncher: (launcher) => launcher,
  shapeStore: (store) => store,
};

function emptyCoverage(): DispatchCoverage {
  return {
    capReached: 0,
    concurrentRounds: 0,
    finishedClean: 0,
    finishedConcern: 0,
    killed: 0,
    launchFailures: 0,
    restarts: 0,
  };
}

async function dormantSleep(): Promise<void> {
  await Promise.withResolvers<null>().promise;
}

const ignored = { count: ZERO };

function ignore(): void {
  ignored.count += ONE;
}

interface DispatchSeedRun {
  readonly coverage: Readonly<DispatchCoverage>;
  readonly violations: readonly string[];
}

export {
  BASE_MS,
  DEFAULT_DISPATCH_OPTIONS,
  DISPATCH_MAX_RUNS,
  FAULT_ODDS,
  OPS_PER_SEED,
  OP_KINDS,
  ROLES,
  STEP_MS,
  dormantSleep,
  emptyCoverage,
  ignore,
};
export type { DispatchCoverage, DispatchOp, DispatchSeedOptions, DispatchSeedRun, SeedInit };
