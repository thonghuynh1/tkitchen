import type { AgentsCoverage, AgentsSeedOptions, AgentsSeedOutcome } from "./agents-sim-types.ts";
import type { AgentsGuardTraceState, AgentsPlanTraceState, AgentsTraceEntry, ProgramKind } from "./agents-trace.ts";
import { ONE, ZERO, emptyAgentsCoverage } from "./agents-sim-types.ts";
import { bootstrapRevOne, executePlanAction, verifyResumeOracle } from "./agents-plan-actions.ts";
import { enabledPlanActions, isPlanTerminal } from "./agents-plan-schedule.ts";
import { hasPersistedEscalation, projectAgentsPlanState } from "./agents-trace.ts";
import type { AgentsRuntime } from "./agents-sim-runtime.ts";
import type { JudgeMove } from "../../modules/judge/index.ts";
import type { PlanActionContext } from "./agents-plan-actions.ts";
import type { PlanActionName } from "./agents-plan-schedule.ts";
import type { PlanState } from "../../modules/plans/index.ts";
import { SeededRandom } from "../world/rng.ts";
import { checkAgentsPlanOracles } from "./agents-oracles.ts";
import { createAgentsRuntime } from "./agents-sim-runtime.ts";
import { driveGuardPart } from "./agents-guard-drive.ts";

const MAX_PLAN_STEPS = 24;
const CRASH_FAULT_CHANCE = 0.25;

class AgentsSimWorld {
  public readonly coverage: AgentsCoverage = emptyAgentsCoverage();
  public readonly violations: string[] = [];
  private readonly planTrace: AgentsTraceEntry<AgentsPlanTraceState>[] = [];
  private readonly options: AgentsSeedOptions;
  private readonly rng: SeededRandom;
  private readonly runtime: AgentsRuntime;
  private readonly seed: number;
  private executor: ProgramKind = "pi";
  private execChanged = false;
  private crashArmed = false;
  private pingSeq = ZERO;
  private forceTriedAtRev = ZERO;
  private uploadTested = false;

  public constructor(seed: number, options: AgentsSeedOptions) {
    this.seed = seed;
    this.options = options;
    this.rng = new SeededRandom(seed);
    this.runtime = createAgentsRuntime({
      getProgram: () => this.executor,
      seed,
      shouldCrashAfterCommit: (): boolean => this.consumeCrashArm(),
    });
  }

  public async run(): Promise<AgentsSeedOutcome> {
    let guardTrace: readonly AgentsTraceEntry<AgentsGuardTraceState>[] = [];
    try {
      await this.runtime.judgeRouter().start();
      await bootstrapRevOne(this.planContext());
      await this.drivePlanPart();
      guardTrace = await this.driveGuard();
    } finally {
      await this.runtime.stopAndClose((text) => {
        this.violations.push(text);
      });
    }
    this.cleanupTempDir();
    return {
      coverage: this.coverage,
      guardTrace,
      planTrace: this.planTrace,
      seed: this.seed,
      violations: this.violations,
    };
  }

  private consumeCrashArm(): boolean {
    if (!this.crashArmed) {
      return false;
    }
    this.crashArmed = false;
    return true;
  }

  private cleanupTempDir(): void {
    const rmErr = this.runtime.removeTempDir();
    if (rmErr !== null) {
      this.violations.push(`seed ${String(this.seed)}: failed to remove temp dir: ${rmErr}`);
    }
  }

  private async driveGuard(): Promise<readonly AgentsTraceEntry<AgentsGuardTraceState>[]> {
    return driveGuardPart({
      brokenGuard: this.options.brokenGuard,
      bumpCoverage: (key): void => {
        this.coverage[key] += ONE;
      },
      cardG: this.runtime.cardG,
      cardOther: this.runtime.cardOther,
      clock: () => this.runtime.clock,
      dispatcher: () => this.runtime.dispatcher(),
      judgeRouter: () => this.runtime.judgeRouter(),
      judgeRunner: () => this.runtime.judgeRunner,
      launcher: () => this.runtime.launcher,
      planG: this.runtime.planG,
      pushViolation: (text): void => {
        this.violations.push(text);
      },
      rng: () => this.rng,
      seed: this.seed,
      stores: this.runtime.stores(),
    });
  }

  private loadPlanA(): PlanState {
    const state = this.runtime.stores().plans().loadState(this.runtime.planA);
    if (state === null) {
      throw new Error("planA missing");
    }
    return state;
  }

  private planContext(): PlanActionContext {
    return {
      brokenGuard: this.options.brokenGuard,
      bumpCoverage: (key): void => {
        this.coverage[key] += ONE;
      },
      clock: () => this.runtime.clock,
      dispatcher: () => this.runtime.dispatcher(),
      executor: () => this.executor,
      injectBlockedSubmit: (): void => {
        this.runtime.injectBlockedSubmit();
      },
      launcher: () => this.runtime.launcher,
      loadPlanA: () => this.loadPlanA(),
      markExecChanged: (): void => {
        this.execChanged = true;
      },
      markForceTriedAtRev: (rev): void => {
        this.forceTriedAtRev = rev;
      },
      markUploadTested: (): void => {
        this.uploadTested = true;
      },
      mintedTokenFor: (runId) => this.runtime.mintedTokenFor(runId),
      nextId: (prefix) => this.runtime.nextId(prefix),
      planA: this.runtime.planA,
      planRouter: () => this.runtime.planRouter(),
      pushViolation: (text): void => {
        this.violations.push(text);
      },
      runEscalationPost: async (reason): Promise<void> => this.runtime.runEscalationPost(reason),
      runJudgeSession: async (moves, allowCrash): Promise<void> => this.runJudgeSession(moves, allowCrash),
      seed: this.seed,
      setExecutor: (program): void => {
        this.executor = program;
      },
      stores: () => this.runtime.stores(),
      uploadTested: () => this.uploadTested,
    };
  }

  private currentPlanSnapshot(): {
    readonly escalated: boolean;
    readonly planState: PlanState;
    readonly projected: AgentsPlanTraceState;
  } {
    const planState = this.loadPlanA();
    const chatEntries = this.runtime.planCardEntries();
    const escalated = hasPersistedEscalation(chatEntries, planState);
    const projected = projectAgentsPlanState({
      chatEntries,
      executor: this.executor,
      lastSession: this.runtime.stores().plans().lastFinishedPlannerSession(this.runtime.planA),
      planState,
      runs: this.runtime.stores().plans().listRuns(this.runtime.planA),
      work: this.runtime.stores().plans().listWork(this.runtime.planA),
    });
    return { escalated, planState, projected };
  }

  private recordPlan(action: string | null): AgentsPlanTraceState {
    const { escalated, planState, projected } = this.currentPlanSnapshot();
    this.planTrace.push({ action, state: projected });
    this.violations.push(
      ...checkAgentsPlanOracles({ action: action ?? "init", escalated, planState, seed: this.seed }),
    );
    return projected;
  }

  private async drivePlanLoop(step: number, state: AgentsPlanTraceState): Promise<AgentsPlanTraceState> {
    if (step >= MAX_PLAN_STEPS || isPlanTerminal(state)) {
      return state;
    }
    const enabled = enabledPlanActions(state, {
      execChanged: this.execChanged,
      forceTriedAtRev: this.forceTriedAtRev,
      rev: this.loadPlanA().plan.currentRev,
      step,
    });
    if (enabled.length === ZERO) {
      return state;
    }
    const nextState = await this.stepPlan(this.rng.pick(enabled));
    return this.drivePlanLoop(step + ONE, nextState);
  }

  private async stepPlan(action: PlanActionName): Promise<AgentsPlanTraceState> {
    if (action === "ownerAnswers") {
      return this.doOwnerAnswers();
    }
    await executePlanAction(action, this.planContext());
    if (action === "escalate") {
      const snapshot = this.currentPlanSnapshot();
      if (!snapshot.escalated) {
        this.violations.push(
          `seed ${String(this.seed)} [escalate]: PRG-006 missing persisted 'blocker needs you' escalation post`,
        );
        return snapshot.projected;
      }
    }
    return this.recordPlan(action);
  }

  private async drivePlanPart(): Promise<void> {
    const initial = this.recordPlan(null);
    const finalState = await this.drivePlanLoop(ZERO, initial);
    if (!isPlanTerminal(finalState)) {
      this.violations.push(`seed ${String(this.seed)}: PRG-006 plan did not reach pending_approval or escalated`);
    }
  }

  private async dispatchJudgeMoves(moves: readonly JudgeMove[], allowCrash: boolean): Promise<void> {
    const shouldCrash = allowCrash && this.rng.next() < CRASH_FAULT_CHANCE;
    this.crashArmed = shouldCrash;
    await this.runtime.runMoves(moves, shouldCrash);
    if (shouldCrash) {
      this.coverage.crashAfterDecideCommit += ONE;
      await this.runtime.recoverAfterCrash((text) => {
        this.violations.push(text);
      });
    }
  }

  private async runJudgeSession(moves: readonly JudgeMove[], allowCrash: boolean): Promise<void> {
    this.pingSeq += ONE;
    const seq = this.runtime.postPing(
      `plan-slip-${String(this.seed)}-${String(this.pingSeq)}`,
      "@waiter continue plan",
    );
    await this.dispatchJudgeMoves([{ kind: "reply", text: "On it.", to: seq }, ...moves], allowCrash);
  }

  private requirePersistedEscalationBeforeAnswer(): void {
    if (!this.currentPlanSnapshot().escalated) {
      this.violations.push(
        `seed ${String(this.seed)} [ownerAnswers]: PRG-006 missing persisted 'blocker needs you' escalation post before owner answer`,
      );
    }
  }

  private async submitOwnerEscalationAnswer(): Promise<void> {
    this.runtime.clock.nextIso();
    this.pingSeq += ONE;
    const seq = this.runtime.postPing(
      `esc-slip-${String(this.seed)}-${String(this.pingSeq)}`,
      "@waiter revise with my guidance",
    );
    await this.dispatchJudgeMoves(
      [
        { kind: "reply", text: "Recorded owner guidance.", to: seq },
        { kind: "decide_escalation", reason: "revise", to: seq },
        { brief: "revise per owner escalation answer", kind: "revise" },
      ],
      true,
    );
  }

  private async doOwnerAnswers(): Promise<AgentsPlanTraceState> {
    this.requirePersistedEscalationBeforeAnswer();
    const lastBefore = this.runtime.stores().plans().lastFinishedPlannerSession(this.runtime.planA);
    await this.submitOwnerEscalationAnswer();
    this.coverage.ownerAnswer += ONE;
    this.recordPlan("ownerAnswers");
    await this.runtime.dispatcher().round();
    verifyResumeOracle(this.planContext(), lastBefore, "judgeRevise");
    return this.recordPlan("judgeRevise");
  }
}

async function runAgentsSeed(seed: number, options: AgentsSeedOptions = {}): Promise<AgentsSeedOutcome> {
  const world = new AgentsSimWorld(seed, options);
  return world.run();
}

export { agentsSimRootEmpty } from "./agents-sim-world.ts";
export { agentsSeedsFromEnv, agentsTracingEnabled } from "./agents-plan-schedule.ts";
export { runAgentsSeed };
export type { AgentsBrokenGuard, AgentsCoverage, AgentsSeedOptions, AgentsSeedOutcome } from "./agents-sim-types.ts";
