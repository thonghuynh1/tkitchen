import { BASE_MS, MAX_STEPS, ONE, STEP_MS, ZERO, emptyE2eCoverage, isDoneState } from "./plans-move-e2e-types.ts";
import type { BoardClock, StoreBundle, StorePaths } from "./plans-move-e2e-board.ts";
import type {
  CardId,
  ChatEntryId,
  E2eCoverage,
  E2eSeedOutcome,
  JudgeSessionKey,
  ModelState,
  RunId,
  TraceEntry,
  TriggerKey,
} from "./plans-move-e2e-types.ts";
import { bootstrapE2eBoard, closeSeedStores, openE2eStores } from "./plans-move-e2e-board.ts";
import { checkE2eInvariants, projectE2eState } from "./plans-move-e2e-state.ts";
import { removeFailure, seedDirectory } from "./plans-storage.ts";
import type { ActionContext } from "./plans-move-e2e-actions.ts";
import { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import { SeededRandom } from "../world/rng.ts";
import type { StationBundle } from "./plans-move-e2e-stations.ts";
import { buildE2eStations } from "./plans-move-e2e-stations.ts";
import { enabledE2eActions } from "./plans-move-e2e-enabled.ts";
import { stepE2eAction } from "./plans-move-e2e-actions.ts";

const nodePath = process.getBuiltinModule("node:path");

class E2eMoveWorld implements ActionContext {
  public readonly coverage: E2eCoverage = emptyE2eCoverage();
  public readonly trace: TraceEntry[] = [];
  public readonly violations: string[] = [];
  private readonly boardClock: BoardClock = {
    currentClockStep: (): number => this.clockSteps,
    nextIso: (): string => this.nextIso(),
  };
  private readonly cardKey: CardId;
  private readonly emittedRunIds = new Set<string>();
  private readonly lastPostedNoteCount = ZERO;
  private readonly launcherDouble = new FakeRunLauncher();
  private readonly mintedTokens = new Map<RunId, string>();
  private readonly paths: StorePaths & { readonly dir: string };
  private readonly pingEntry: ChatEntryId;
  private readonly pingTrigger: TriggerKey;
  private readonly rng: SeededRandom;
  private readonly seedValue: number;
  private activeHandleValue: string | null = null;
  private activeRunIdValue: RunId | null = null;
  private activeTokenValue: string | null = null;
  private badTokenAccepted = false;
  private clockSteps = ZERO;
  private crashes = ZERO;
  private crossPlanAccepted = false;
  private duplicateTrigger = false;
  private hostPortValue = ONE;
  private judgeWokenValue = false;
  private lastJudgeSessionId: JudgeSessionKey = "";
  private mechanicalWokeJudge = false;
  private mintSeq = ZERO;
  private runPort = ZERO;
  private stationBundle: StationBundle;
  private storeBundle: StoreBundle;
  private up = true;

  public constructor(seed: number) {
    this.seedValue = seed;
    this.rng = new SeededRandom(seed);
    const seedPaths = seedDirectory(seed);
    this.paths = {
      boardPath: nodePath.join(seedPaths.dir, "board.db"),
      dir: seedPaths.dir,
      kitchenPath: seedPaths.dbPath,
    };
    this.storeBundle = openE2eStores(this.paths, this.boardClock);
    const boot = bootstrapE2eBoard(this.storeBundle, seed, this.boardClock);
    this.cardKey = boot.cardId;
    this.pingEntry = boot.pingEntryId;
    this.pingTrigger = boot.pingTriggerId;
    this.stationBundle = this.makeStations();
  }

  public activeHandle(): string | null {
    return this.activeHandleValue;
  }

  public activeRunId(): RunId | null {
    return this.activeRunIdValue;
  }

  public activeToken(): string | null {
    return this.activeTokenValue;
  }

  public bumpCoverage(key: keyof E2eCoverage): void {
    this.coverage[key] += ONE;
  }

  public cardId(): CardId {
    return this.cardKey;
  }

  public closeForCrash(): void {
    this.closeStores();
  }

  public hostPort(): number {
    return this.hostPortValue;
  }

  public incrementCrashes(): void {
    this.crashes += ONE;
  }

  public incrementHostPort(): void {
    this.hostPortValue += ONE;
  }

  public judgeWoken(): boolean {
    return this.judgeWokenValue;
  }

  public launcher(): FakeRunLauncher {
    return this.launcherDouble;
  }

  public markBadTokenAccepted(): void {
    this.badTokenAccepted = true;
  }

  public markCrossPlanAccepted(): void {
    this.crossPlanAccepted = true;
  }

  public markMechanicalWokeJudge(): void {
    this.mechanicalWokeJudge = true;
  }

  public mintedTokenFor(id: RunId): string | null {
    return this.mintedTokens.get(id) ?? null;
  }

  public pingEntryId(): ChatEntryId {
    return this.pingEntry;
  }

  public pingTriggerId(): TriggerKey {
    return this.pingTrigger;
  }

  public rebuildAfterCrash(): void {
    this.storeBundle = openE2eStores(this.paths, this.boardClock);
    this.stationBundle = this.makeStations();
  }

  public seed(): number {
    return this.seedValue;
  }

  public setActiveRun(runId: RunId, token: string | null, handle: string | null): void {
    this.activeRunIdValue = runId;
    this.activeTokenValue = token;
    this.activeHandleValue = handle;
    this.runPort = this.hostPortValue;
  }

  public setLastJudgeSessionId(id: JudgeSessionKey): void {
    this.lastJudgeSessionId = id;
  }

  public setUp(up: boolean): void {
    this.up = up;
  }

  public stations(): StationBundle {
    return this.stationBundle;
  }

  public stores(): StoreBundle {
    return this.storeBundle;
  }

  public async run(): Promise<E2eSeedOutcome> {
    try {
      const initial = this.record(null);
      const finalState = await this.driveLoop(ZERO, initial);
      if (!isDoneState(finalState)) {
        this.violations.push(
          `seed ${String(this.seedValue)}: PRG-005 did not reach done state (${JSON.stringify(finalState)})`,
        );
      }
    } finally {
      this.closeStores();
    }
    this.recordCleanupFailure();
    return { coverage: this.coverage, trace: this.trace, violations: this.violations };
  }

  private nextIso(): string {
    this.clockSteps += ONE;
    return new Date(BASE_MS + this.clockSteps * STEP_MS).toISOString();
  }

  private makeStations(): StationBundle {
    return buildE2eStations(this.storeBundle, {
      clock: (): BoardClock => this.boardClock,
      hasEmittedRun: (runId: RunId): boolean => this.emittedRunIds.has(runId),
      hostPort: (): number => this.hostPortValue,
      launcher: (): FakeRunLauncher => this.launcherDouble,
      markEmittedRun: (runId: RunId): void => {
        this.emittedRunIds.add(runId);
      },
      nextMintSeq: (): number => {
        this.mintSeq += ONE;
        return this.mintSeq;
      },
      onDuplicateTrigger: (): void => {
        this.duplicateTrigger = true;
      },
      onJudgeWoken: (): void => {
        this.judgeWokenValue = true;
      },
      onMintedToken: (runId, token): void => {
        this.mintedTokens.set(runId, token);
      },
      seed: (): number => this.seedValue,
    });
  }

  private record(action: string | null): ModelState {
    const state = projectE2eState({
      activeHandle: this.activeHandleValue,
      activeToken: this.activeTokenValue,
      badTokenAccepted: this.badTokenAccepted,
      cardId: this.cardKey,
      crashes: this.crashes,
      crossPlanAccepted: this.crossPlanAccepted,
      duplicateTrigger: this.duplicateTrigger,
      hostPort: this.hostPortValue,
      judgeWoken: this.judgeWokenValue,
      lastJudgeSessionId: this.lastJudgeSessionId,
      lastPostedNoteCount: this.lastPostedNoteCount,
      launcher: (): FakeRunLauncher => this.launcherDouble,
      mechanicalWokeJudge: this.mechanicalWokeJudge,
      runPort: this.runPort,
      stores: (): StoreBundle => this.storeBundle,
      trace: this.trace,
      up: this.up,
    });
    this.trace.push({ action, state });
    this.violations.push(...checkE2eInvariants(this.seedValue, state, action ?? "init"));
    return state;
  }

  private async driveLoop(step: number, state: Readonly<ModelState>): Promise<ModelState> {
    if (step >= MAX_STEPS || isDoneState(state)) {
      return state;
    }
    const enabled = enabledE2eActions(state, this.coverage);
    if (enabled.length === ZERO) {
      return state;
    }
    const chosen = this.rng.pick(enabled);
    await stepE2eAction(this, { action: chosen, at: this.nextIso(), state });
    return this.driveLoop(step + ONE, this.record(chosen));
  }

  private closeStores(): void {
    const failure = closeSeedStores(this.storeBundle, this.seedValue);
    if (failure !== null) {
      this.violations.push(failure);
    }
  }

  private recordCleanupFailure(): void {
    const rmErr = removeFailure(this.paths.dir);
    if (rmErr !== null) {
      this.violations.push(`seed ${String(this.seedValue)}: temp dir not removed: ${rmErr}`);
    }
  }
}

function readE2eTraceSeed(): number | null {
  const { env } = process;
  const traceOut = env["DST_TRACE_OUT"] ?? "";
  if (traceOut === "") {
    return null;
  }
  const rawSeed = env["DST_SEED"] ?? "";
  if (/^\d+$/u.test(rawSeed)) {
    return Math.trunc(Number(rawSeed));
  }
  return ONE;
}

async function runE2eMoveSeed(seed: number): Promise<E2eSeedOutcome> {
  const world = new E2eMoveWorld(seed);
  return world.run();
}

export { readE2eTraceSeed, runE2eMoveSeed };
export type { E2eCoverage, E2eSeedOutcome, TraceEntry } from "./plans-move-e2e-types.ts";
