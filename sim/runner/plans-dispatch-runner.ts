import {
  BASE_MS,
  DEFAULT_DISPATCH_OPTIONS,
  DISPATCH_MAX_RUNS,
  FAULT_ODDS,
  OPS_PER_SEED,
  OP_KINDS,
  ROLES,
  STEP_MS,
  emptyCoverage,
} from "./plans-dispatch-options.ts";
import { DatabaseSync, removeFailure, seedDirectory, tryRemove } from "./plans-storage.ts";
import type {
  DispatchCoverage,
  DispatchOp,
  DispatchSeedOptions,
  DispatchSeedRun,
  SeedInit,
} from "./plans-dispatch-options.ts";
import type { Dispatcher, RunMint } from "../../modules/dispatcher/index.ts";
import {
  ONE,
  PLAN,
  ZERO,
  buildDispatcher,
  buildSnapshot,
  checkInvariants,
  checkKilledRun,
  checkProgress,
  checkSwept,
  clearQuiesce,
  closeAll,
  insertStepHold,
  makeSimMint,
  openPlan,
  pickLiveRun,
  quiesceRounds,
  runFinishedTrigger,
  simWorkInput,
} from "./plans-dispatch-checks.ts";
import type { RunId, WorkRun } from "../../modules/plans/index.ts";
import type { DispatchCheckSnapshot } from "./plans-dispatch-checks.ts";
import { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { SeededRandom } from "../world/rng.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";

type RawDb = InstanceType<typeof DatabaseSync>;

class DispatchSeed {
  public readonly coverage: DispatchCoverage = emptyCoverage();
  public readonly dir: string;
  private readonly kitchen: KitchenStore;
  private readonly launcher = new FakeRunLauncher();
  private readonly mint: RunMint;
  private readonly mintedTokens = new Map<RunId, string>();
  private readonly options: DispatchSeedOptions;
  private readonly raw: RawDb;
  private readonly rng: SeededRandom;
  private readonly seed: number;
  private readonly store: SqlitePlanStore;
  private readonly violations: string[] = [];
  private clockSteps = ZERO;
  private dispatcher: Dispatcher;
  private wakeCount = ZERO;
  private works = ZERO;

  public constructor(init: SeedInit) {
    this.seed = init.seed;
    this.dir = init.dir;
    this.options = init.options;
    this.store = new SqlitePlanStore(init.dbPath);
    this.kitchen = new KitchenStore(init.dbPath);
    this.raw = new DatabaseSync(init.dbPath);
    this.rng = new SeededRandom(init.seed);
    this.mint = makeSimMint(init.seed, (id, token) => {
      this.mintedTokens.set(id, token);
    });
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
      mintedTokens: this.mintedTokens,
      raw: this.raw,
      seed: this.seed,
      store: this.store,
      wakeCount: this.wakeCount,
    });
  }

  private nextDate(): Date {
    this.clockSteps += ONE;
    return new Date(BASE_MS + this.clockSteps * STEP_MS);
  }

  private newDispatcher(): Dispatcher {
    return buildDispatcher({
      announce: (facts) => {
        this.kitchen.insertEvent(runFinishedTrigger(facts));
      },
      launcher: this.launcher,
      mint: this.mint,
      now: () => this.nextDate(),
      onTrigger: () => {
        this.wakeCount += ONE;
      },
      options: this.options,
      store: this.store,
    });
  }

  private async attempt(): Promise<readonly string[]> {
    openPlan(this.store, PLAN);
    await this.dispatcher.start();
    await this.runOps(ZERO);
    this.launcher.failStart = null;
    clearQuiesce(this.launcher, this.store, this.nextDate().toISOString());
    await quiesceRounds(
      this.works + this.options.dispatcherMaxRuns + ONE,
      async () => this.dispatcher.round(),
      () => {
        clearQuiesce(this.launcher, this.store, this.nextDate().toISOString());
      },
    );
    await this.dispatcher.round();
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
        this.works += ONE;
        this.store.enqueueWork(
          simWorkInput({
            at: this.nextDate().toISOString(),
            rev: this.works,
            role: this.rng.pick(ROLES),
            seed: this.seed,
          }),
        );
      },
      finishClean: () => {
        this.finishActive("clean");
      },
      finishConcern: () => {
        this.finishActive("concern");
      },
      hold: () => {
        const run = this.pickActive();
        if (run !== null && run.stepKey !== null) {
          insertStepHold(this.raw, run.stepKey, run.id);
        }
      },
      kill: async () => {
        await this.kill();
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
    const at = this.nextDate().toISOString();
    if (outcome === "clean") {
      if (this.store.finishRun({ at, concern: null, outcome, runId: run.id })) {
        this.coverage.finishedClean += ONE;
      }
      return;
    }
    if (this.store.finishRun({ at, concern: "sim concern", outcome, runId: run.id })) {
      this.coverage.finishedConcern += ONE;
    }
  }

  private tkStart(): void {
    const starting = this.store.listActiveRuns().filter((run) => run.status === "starting");
    if (starting.length > ZERO) {
      this.store.startRun(this.rng.pick(starting).id, {
        at: this.nextDate().toISOString(),
        handle: null,
        sessionFile: null,
      });
    }
  }

  private async kill(): Promise<void> {
    const chosen = pickLiveRun(this.store.listActiveRuns(), this.launcher.liveHandles(), (items) =>
      this.rng.pick(items),
    );
    if (chosen === null) {
      return;
    }
    this.coverage.killed += ONE;
    this.launcher.kill(chosen.handle);
    const wakesBefore = this.wakeCount;
    await this.dispatcher.round();
    this.violations.push(
      ...checkKilledRun(this.snapshot(), { runId: chosen.runId, wakesAdded: this.wakeCount - wakesBefore }),
    );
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
    const wakesBefore = this.wakeCount;
    this.dispatcher = this.newDispatcher();
    this.launcher.failStart = null;
    await this.dispatcher.start();
    this.violations.push(...checkSwept(this.snapshot(), { before, wakesAdded: this.wakeCount - wakesBefore }));
  }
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
export type { DispatchSeedRun } from "./plans-dispatch-options.ts";
