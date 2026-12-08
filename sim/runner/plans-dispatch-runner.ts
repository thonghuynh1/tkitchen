import {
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
} from "./plans-dispatch-options.ts";
import { DatabaseSync, removeFailure, seedDirectory, tryRemove } from "./plans-storage.ts";
import type { DispatchCoverage, DispatchOp, DispatchSeedOptions, SeedInit } from "./plans-dispatch-options.ts";
import {
  ONE,
  PLAN,
  ZERO,
  buildSnapshot,
  checkInvariants,
  checkProgress,
  checkSwept,
  closeAll,
  insertStepHold,
  makeSimMint,
  openPlan,
  runFinishedTrigger,
  simWorkInput,
} from "./plans-dispatch-checks.ts";
import type { RunFinishedFacts, RunMint } from "../../modules/dispatcher/index.ts";
import type { DispatchCheckSnapshot } from "./plans-dispatch-checks.ts";
import { Dispatcher } from "../../modules/dispatcher/index.ts";
import { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { SeededRandom } from "../world/rng.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import type { WorkRun } from "../../modules/plans/index.ts";

type RawDb = InstanceType<typeof DatabaseSync>;

class DispatchSeed {
  public readonly coverage: DispatchCoverage = emptyCoverage();
  public readonly dir: string;
  private readonly kitchen: KitchenStore;
  private readonly launcher = new FakeRunLauncher();
  private readonly mint: RunMint;
  private readonly options: DispatchSeedOptions;
  private readonly raw: RawDb;
  private readonly rng: SeededRandom;
  private readonly seed: number;
  private readonly store: SqlitePlanStore;
  private readonly violations: string[] = [];
  private clockSteps = ZERO;
  private dispatcher: Dispatcher;
  private works = ZERO;

  public constructor(init: SeedInit) {
    this.seed = init.seed;
    this.dir = init.dir;
    this.options = init.options;
    this.store = new SqlitePlanStore(init.dbPath);
    this.kitchen = new KitchenStore(init.dbPath);
    this.raw = new DatabaseSync(init.dbPath);
    this.rng = new SeededRandom(init.seed);
    this.mint = makeSimMint(init.seed);
    this.dispatcher = this.newDispatcher();
  }

  public async runAndClean(): Promise<readonly string[]> {
    let violations: readonly string[] = [];
    try {
      violations = await this.attempt();
    } finally {
      closeAll(this.raw, this.kitchen, this.store);
    }
    const failure = removeFailure(this.dir);
    if (failure !== null) {
      return [...violations, `seed ${String(this.seed)}: temp dir was not removed: ${failure}`];
    }
    return violations;
  }

  private snapshot(): DispatchCheckSnapshot {
    return buildSnapshot({
      kitchen: this.kitchen,
      launcher: this.launcher,
      raw: this.raw,
      seed: this.seed,
      store: this.store,
    });
  }

  private newDispatcher(): Dispatcher {
    return new Dispatcher({
      announcer: {
        announce: (facts: RunFinishedFacts) => {
          this.kitchen.insertEvent(runFinishedTrigger(facts));
        },
      },
      clock: {
        now: () => {
          this.clockSteps += ONE;
          return new Date(BASE_MS + this.clockSteps * STEP_MS);
        },
      },
      launcher: this.options.shapeLauncher(this.launcher),
      machine: "sim",
      maxRuns: this.options.dispatcherMaxRuns,
      mint: this.mint,
      onError: ignore,
      onTrigger: ignore,
      scheduler: { sleep: dormantSleep },
      store: this.options.shapeStore(this.store),
      tkUrl: "http://127.0.0.1:1",
    });
  }

  private async attempt(): Promise<readonly string[]> {
    openPlan(this.store, PLAN);
    await this.dispatcher.start();
    await this.runOps(ZERO);
    await this.quiesce();
    const snap = this.snapshot();
    this.violations.push(...checkInvariants(snap, "quiescent"), ...checkProgress(snap));
    return this.violations;
  }

  private async runOps(opIndex: number): Promise<void> {
    if (opIndex >= OPS_PER_SEED) {
      return;
    }
    await this.applyOp(this.rng.pick(OP_KINDS));
    this.violations.push(...checkInvariants(this.snapshot(), `op ${String(opIndex)}`));
    await this.runOps(opIndex + ONE);
  }

  private applyOp(kind: DispatchOp): Promise<void> | void {
    const ops: Record<DispatchOp, () => Promise<void> | void> = {
      concurrentRounds: async () => {
        this.coverage.concurrentRounds += ONE;
        await Promise.all([this.dispatcher.round(), this.dispatcher.round()]);
      },
      enqueue: () => {
        this.enqueue();
      },
      finishClean: () => {
        this.finishActive("clean");
      },
      finishConcern: () => {
        this.finishActive("concern");
      },
      hold: () => {
        this.hold();
      },
      kill: () => {
        this.kill();
      },
      restart: async () => {
        await this.restart();
      },
      round: async () => {
        await this.dispatcher.round();
        if (this.store.listActiveRuns().length === DISPATCH_MAX_RUNS) {
          this.coverage.capReached += ONE;
        }
      },
      tkStart: () => {
        this.tkStart();
      },
      toggleLaunchFault: () => {
        this.toggleLaunchFault();
      },
    };
    return ops[kind]();
  }

  private stamp(): string {
    this.clockSteps += ONE;
    return new Date(BASE_MS + this.clockSteps * STEP_MS).toISOString();
  }

  private enqueue(): void {
    this.works += ONE;
    this.store.enqueueWork(
      simWorkInput({ at: this.stamp(), rev: this.works, role: this.rng.pick(ROLES), seed: this.seed }),
    );
  }

  private pickActive(): WorkRun | null {
    const active = this.store.listActiveRuns();
    if (active.length === ZERO) {
      return null;
    }
    return this.rng.pick(active);
  }

  private finishActive(outcome: "clean" | "concern"): void {
    const run = this.pickActive();
    if (run === null) {
      return;
    }
    let concern: string | null = "sim concern";
    if (outcome === "clean") {
      this.coverage.finishedClean += ONE;
      concern = null;
    } else {
      this.coverage.finishedConcern += ONE;
    }
    this.store.finishRun({ at: this.stamp(), concern, outcome, runId: run.id });
  }

  private tkStart(): void {
    const starting = this.store.listActiveRuns().filter((run) => run.status === "starting");
    if (starting.length > ZERO) {
      this.store.startRun(this.rng.pick(starting).id, { at: this.stamp(), handle: null, sessionFile: null });
    }
  }

  private hold(): void {
    const run = this.pickActive();
    if (run !== null && run.stepKey !== null) {
      insertStepHold(this.raw, run.stepKey, run.id);
    }
  }

  private kill(): void {
    const live = this.launcher.liveHandles();
    if (live.length > ZERO) {
      this.coverage.killed += ONE;
      this.launcher.kill(this.rng.pick(live));
    }
  }

  private toggleLaunchFault(): void {
    if (this.launcher.failStart === null && this.rng.next() < FAULT_ODDS) {
      this.coverage.launchFailures += ONE;
      this.launcher.failStart = "sim launch failure";
      return;
    }
    this.launcher.failStart = null;
  }

  private async restart(): Promise<void> {
    this.coverage.restarts += ONE;
    const before = this.store.listActiveRuns().map((run) => run.id);
    this.dispatcher = this.newDispatcher();
    this.launcher.failStart = null;
    this.dispatcher.startupSweep();
    this.violations.push(...checkSwept(this.snapshot(), before));
    await this.dispatcher.start();
  }

  private async quiesce(): Promise<void> {
    this.launcher.failStart = null;
    this.launcher.killAll();
    await this.quiesceRounds(this.works + this.options.dispatcherMaxRuns + ONE);
    await this.dispatcher.round();
  }

  private async quiesceRounds(remaining: number): Promise<void> {
    if (remaining <= ZERO) {
      return;
    }
    await this.dispatcher.round();
    this.launcher.killAll();
    await this.quiesceRounds(remaining - ONE);
  }
}

interface DispatchSeedRun {
  readonly coverage: Readonly<DispatchCoverage>;
  readonly violations: readonly string[];
}

async function runDispatchSeed(
  seed: number,
  options: Readonly<Partial<DispatchSeedOptions>> = {},
): Promise<DispatchSeedRun> {
  const paths = seedDirectory(seed);
  try {
    const run = new DispatchSeed({
      dbPath: paths.dbPath,
      dir: paths.dir,
      options: { ...DEFAULT_DISPATCH_OPTIONS, ...options },
      seed,
    });
    return { coverage: run.coverage, violations: await run.runAndClean() };
  } catch (error) {
    tryRemove(paths.dir);
    throw error;
  }
}

export { runDispatchSeed };
export type { DispatchSeedRun };
