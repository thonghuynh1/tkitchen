import type { AgentsGuardTraceState, AgentsTraceEntry } from "./agents-trace.ts";
import type { GuardAction, GuardContext } from "./agents-guard-actions.ts";
import type { JudgeGate, JudgeGrant } from "../../modules/judge/index.ts";
import { ONE, ZERO } from "./agents-sim-types.ts";
import { createSimClock, padId } from "./agents-sim-ids.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { buildSimGate } from "./agents-sim-judge.ts";
import { checkAgentsGuardOracles } from "./agents-oracles.ts";
import { executeGuardAction } from "./agents-guard-actions.ts";
import { mintGrant } from "../../modules/judge/index.ts";
import { projectAgentsGuardState } from "./agents-trace.ts";
import { seedGuardChat } from "./agents-guard-gate.ts";

const MAX_STARTS = 5;
const MAX_GUARD_STEPS = 22;
const BUDGET_UNITS = 3;
const INITIAL_PROMPT_TOKENS = 18_000;
const GRANT_TTL_MS = 180_000;
const MAX_SEARCHES = 2;
const MAX_READ_REFUSALS = 2;

interface GuardDriveInput extends Pick<
  GuardContext,
  | "brokenGuard"
  | "bumpCoverage"
  | "cardG"
  | "clock"
  | "dispatcher"
  | "judgeRouter"
  | "judgeRunner"
  | "launcher"
  | "planG"
  | "pushViolation"
  | "rng"
  | "seed"
  | "stores"
> {
  readonly cardOther: CardId;
}

function canStartGuardRun(state: AgentsGuardTraceState): boolean {
  return state.run === "none" && state.starts < MAX_STARTS && !state.cardPaused && !state.hostPaused;
}

function canRetryGuard(state: AgentsGuardTraceState): boolean {
  return (state.cardPaused || state.hostPaused) && state.retries < ONE;
}

function enabledDispatcherActions(state: AgentsGuardTraceState): GuardAction[] {
  const actions: GuardAction[] = [];
  if (canStartGuardRun(state)) {
    actions.push("startRun", "startRun", "launchRejected");
  }
  if (state.run === "running") {
    actions.push("finishClean", "failOther", "failOther", "deadlineKill", "failSetup");
  }
  if (canRetryGuard(state)) {
    actions.push("ownerRetry", "ownerRetry");
  }
  return actions;
}

function enabledReadActions(state: AgentsGuardTraceState, refusalCount: number): GuardAction[] {
  if (state.used < BUDGET_UNITS) {
    return ["judgeRead", "judgeRead"];
  }
  if (refusalCount < MAX_READ_REFUSALS) {
    return ["readRefused", "readRefused"];
  }
  return [];
}

function enabledLiveGateActions(
  state: AgentsGuardTraceState,
  counts: Readonly<{ readonly refusalCount: number; readonly searchCount: number }>,
): GuardAction[] {
  const actions: GuardAction[] = [...enabledReadActions(state, counts.refusalCount)];
  if (counts.searchCount < MAX_SEARCHES) {
    actions.push("judgeSearch");
  }
  if (!state.injected) {
    actions.push("injectedOtherCard");
  }
  if (state.used >= BUDGET_UNITS && state.injected) {
    actions.push("grantExpires");
  }
  return actions;
}

function enabledGateActions(
  state: AgentsGuardTraceState,
  counts: Readonly<{ readonly refusalCount: number; readonly searchCount: number }>,
): GuardAction[] {
  if (state.grantLive) {
    return enabledLiveGateActions(state, counts);
  }
  if (!state.lateCalled) {
    return ["callAfterExpiry", "callAfterExpiry"];
  }
  return [];
}

class GuardDriver {
  private readonly input: GuardDriveInput;
  private readonly gateClock = createSimClock();
  private readonly gate: JudgeGate;
  private readonly grant: JudgeGrant;
  private readonly liftTimestamps: string[] = [];
  private readonly trace: AgentsTraceEntry<AgentsGuardTraceState>[] = [];
  private injected = false;
  private lateCalled = false;
  private startedWhilePaused = false;
  private wrongCardReturned = false;
  private searchCount = ZERO;
  private refusalCount = ZERO;
  private workSeq = ZERO;
  private readCursor: number;

  public constructor(input: GuardDriveInput) {
    this.input = input;
    this.readCursor = seedGuardChat(input.stores, { cardG: input.cardG, cardOther: input.cardOther }, input.seed) + ONE;
    const expiresAt = new Date(this.gateClock.now().getTime() + GRANT_TTL_MS).toISOString();
    this.grant = mintGrant({
      cardKey: input.cardG,
      expiresAt,
      planId: input.planG,
      sessionKey: padId("gs", input.seed, ONE),
      spentTokens: INITIAL_PROMPT_TOKENS,
    });
    this.gate = buildSimGate(input.stores, () => this.gateClock);
  }

  public async run(): Promise<readonly AgentsTraceEntry<AgentsGuardTraceState>[]> {
    const initial = this.record(null);
    const finalState = await this.driveLoop(ZERO, initial);
    const settled = await this.settleHorizon(finalState);
    if (settled.run !== "none") {
      this.input.pushViolation(`seed ${String(this.input.seed)}: PRG-007 guard run still active at end of horizon`);
    }
    return this.trace;
  }

  private async settleHorizon(state: AgentsGuardTraceState): Promise<AgentsGuardTraceState> {
    if (state.run !== "running") {
      return state;
    }
    if (this.input.brokenGuard === "skip-2h-stop") {
      this.input.pushViolation(`seed ${String(this.input.seed)}: PRG-007 running worker never ended within horizon`);
      return state;
    }
    await executeGuardAction("finishClean", this.context(), state);
    return this.record("finishClean");
  }

  private async driveLoop(step: number, state: AgentsGuardTraceState): Promise<AgentsGuardTraceState> {
    if (step >= MAX_GUARD_STEPS) {
      return state;
    }
    const enabled = [
      ...enabledDispatcherActions(state),
      ...enabledGateActions(state, { refusalCount: this.refusalCount, searchCount: this.searchCount }),
    ];
    if (enabled.length === ZERO) {
      return state;
    }
    const action = this.input.rng().pick(enabled);
    await executeGuardAction(action, this.context(), state);
    return this.driveLoop(step + ONE, this.record(action));
  }

  private context(): GuardContext {
    return {
      brokenGuard: this.input.brokenGuard,
      bumpCoverage: this.input.bumpCoverage,
      cardG: this.input.cardG,
      clock: this.input.clock,
      dispatcher: this.input.dispatcher,
      gate: (): JudgeGate => this.gate,
      gateClock: (): VirtualSimClock => this.gateClock,
      grant: this.grant,
      judgeRouter: this.input.judgeRouter,
      judgeRunner: this.input.judgeRunner,
      launcher: this.input.launcher,
      markInjected: (): void => {
        this.injected = true;
      },
      markLateCalled: (): void => {
        this.lateCalled = true;
      },
      markStartedWhilePaused: (): void => {
        this.startedWhilePaused = true;
      },
      markWrongCard: (): void => {
        this.wrongCardReturned = true;
      },
      nextWorkSeq: (): number => {
        this.workSeq += ONE;
        return this.workSeq;
      },
      noteRefusal: (): void => {
        this.refusalCount += ONE;
      },
      noteSearch: (): void => {
        this.searchCount += ONE;
      },
      planG: this.input.planG,
      pushLiftAt: (at): void => {
        this.liftTimestamps.push(at);
      },
      pushViolation: this.input.pushViolation,
      readCursor: (): number => this.readCursor,
      rng: this.input.rng,
      seed: this.input.seed,
      setReadCursor: (seq): void => {
        this.readCursor = seq;
      },
      stores: this.input.stores,
    };
  }

  private record(action: string | null): AgentsGuardTraceState {
    const activePauses = this.input.stores.plans().listActivePauses(this.input.cardG);
    const guardRuns = this.input.stores.plans().listRuns(this.input.planG);
    const state = projectAgentsGuardState({
      activePauses,
      cardId: this.input.cardG,
      gate: this.gate,
      grant: this.grant,
      guardRuns,
      injected: this.injected,
      lateCalled: this.lateCalled,
      liftTimestamps: this.liftTimestamps,
    });
    this.trace.push({ action, state });
    for (const violation of checkAgentsGuardOracles({
      action: action ?? "init",
      activePauses,
      cardId: this.input.cardG,
      grant: this.grant,
      guardRuns,
      liftTimestamps: this.liftTimestamps,
      planId: this.input.planG,
      seed: this.input.seed,
      startedWhilePaused: this.startedWhilePaused,
      wrongCardReturned: this.wrongCardReturned,
    })) {
      this.input.pushViolation(violation);
    }
    return state;
  }
}

async function driveGuardPart(input: GuardDriveInput): Promise<readonly AgentsTraceEntry<AgentsGuardTraceState>[]> {
  const driver = new GuardDriver(input);
  return driver.run();
}

export { driveGuardPart };
export type { GuardDriveInput };
