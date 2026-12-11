import type { AgentsStoreBundle, StorePaths } from "./agents-sim-world.ts";
import type { JudgeMove, JudgeRouter } from "../../modules/judge/index.ts";
import {
  OWNER_ID,
  OWNER_VIEWER,
  asCardId,
  asPlanId,
  asRunId,
  asWorkId,
  createSimClock,
  createSimScheduler,
  padId,
} from "./agents-sim-ids.ts";
import type { PlanId, RunId } from "../../modules/plans/index.ts";
import { ScriptedJudgeRunner, buildSimJudgeRouter, postOwnerPing, waitForJudgeSettled } from "./agents-sim-judge.ts";
import { buildSimStations, insertVerifierEscalationTrigger } from "./agents-sim-stations.ts";
import {
  closeAgentsStores,
  createSimCard,
  forcePlanPendingApproval,
  makeSeedDir,
  openAgentsStores,
  removeSeedDir,
} from "./agents-sim-world.ts";
import { AgentsFakeLauncher } from "./agents-sim-launcher.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import type { ProgramKind } from "./agents-trace.ts";

const ZERO = 0;
const ONE = 1;

interface RuntimeHooks {
  readonly getProgram: () => ProgramKind;
  readonly seed: number;
  readonly shouldCrashAfterCommit: () => boolean;
}

type BuiltStations = ReturnType<typeof buildSimStations>;

function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

async function stopJudgeSafely(getJudge: () => JudgeRouter, onNonCrash: (error: unknown) => void): Promise<void> {
  try {
    await getJudge().stop();
  } catch (error) {
    if (!(error instanceof ProcessCrash)) {
      onNonCrash(error);
    }
  }
}

class AgentsRuntime {
  public readonly clock = createSimClock();
  public readonly judgeRunner = new ScriptedJudgeRunner();
  public readonly launcher = new AgentsFakeLauncher();
  public readonly paths: StorePaths;
  private readonly entities: {
    readonly cardA: CardId;
    readonly cardG: CardId;
    readonly cardOther: CardId;
    readonly planA: PlanId;
    readonly planG: PlanId;
  };
  private readonly hooks: RuntimeHooks;
  private readonly mintedTokens = new Map<RunId, string>();
  private scheduler = createSimScheduler();
  private storeBundle: AgentsStoreBundle;
  private judge: JudgeRouter;
  private stations: BuiltStations;
  private idSeq = ZERO;
  private mintSeq = ZERO;

  public constructor(hooks: RuntimeHooks) {
    this.hooks = hooks;
    this.paths = makeSeedDir(hooks.seed);
    this.storeBundle = openAgentsStores(
      this.paths,
      () => this.clock,
      (prefix) => this.nextId(prefix),
    );
    this.judge = this.makeJudge();
    this.stations = this.makeStations();
    this.entities = this.bootstrapEntities();
  }

  public get cardA(): CardId {
    return this.entities.cardA;
  }

  public get cardG(): CardId {
    return this.entities.cardG;
  }

  public get cardOther(): CardId {
    return this.entities.cardOther;
  }

  public get planA(): PlanId {
    return this.entities.planA;
  }

  public get planG(): PlanId {
    return this.entities.planG;
  }

  public dispatcher(): BuiltStations["dispatcher"] {
    return this.stations.dispatcher;
  }

  public judgeRouter(): JudgeRouter {
    return this.judge;
  }

  public planRouter(): BuiltStations["planRouter"] {
    return this.stations.planRouter;
  }

  public stores(): AgentsStoreBundle {
    return this.storeBundle;
  }

  public mintedTokenFor(runId: RunId): string | undefined {
    return this.mintedTokens.get(runId);
  }

  public nextId(prefix: string): string {
    this.idSeq += ONE;
    return padId(prefix, this.hooks.seed, this.idSeq);
  }

  public postPing(slip: string, text: string): number {
    return postOwnerPing({ cardId: this.cardA, slip, stores: this.storeBundle, text }).seq;
  }

  public planCardEntries(): ReturnType<ReturnType<AgentsStoreBundle["chatStore"]>["listEntriesAfter"]> {
    return this.storeBundle.chatStore().listEntriesAfter(this.cardA, ZERO);
  }

  public injectBlockedSubmit(): void {
    forcePlanPendingApproval(this.paths.kitchenPath, this.planA);
  }

  public async runEscalationPost(reason: string): Promise<void> {
    const trigger = insertVerifierEscalationTrigger({
      at: this.clock.nextIso(),
      cardId: this.cardA,
      planId: this.planA,
      runId: asRunId(this.nextId("vr")),
      stores: this.storeBundle,
      workId: asWorkId(this.nextId("vw")),
    });
    this.judgeRunner.arm({ moves: [{ kind: "escalate", reason, to: ZERO }] });
    this.stations.planRouter.routeTrigger(trigger);
    await waitForJudgeSettled({ expectUnpostedOnly: false, judgeRouter: () => this.judge, stores: this.storeBundle });
  }

  public async runMoves(moves: readonly JudgeMove[], expectUnpostedOnly: boolean): Promise<void> {
    this.judgeRunner.arm({ moves });
    this.judge.notify();
    await waitForJudgeSettled({ expectUnpostedOnly, judgeRouter: () => this.judge, stores: this.storeBundle });
  }

  public async recoverAfterCrash(pushViolation: (text: string) => void): Promise<void> {
    await stopJudgeSafely(
      () => this.judge,
      (error) => {
        throw toError(error);
      },
    );
    const closeErr = closeAgentsStores(this.storeBundle, this.hooks.seed);
    if (closeErr !== null) {
      pushViolation(closeErr);
    }
    this.scheduler = createSimScheduler();
    this.storeBundle = openAgentsStores(
      this.paths,
      () => this.clock,
      (prefix) => this.nextId(prefix),
    );
    this.judge = this.makeJudge();
    this.stations = this.makeStations();
    await this.judge.start();
    await waitForJudgeSettled({ expectUnpostedOnly: false, judgeRouter: () => this.judge, stores: this.storeBundle });
  }

  public async stopAndClose(pushViolation: (text: string) => void): Promise<void> {
    await stopJudgeSafely(
      () => this.judge,
      (error) => {
        pushViolation(`seed ${String(this.hooks.seed)}: judgeRouter stop failed: ${String(error)}`);
      },
    );
    const closeErr = closeAgentsStores(this.storeBundle, this.hooks.seed);
    if (closeErr !== null) {
      pushViolation(closeErr);
    }
  }

  public removeTempDir(): string | null {
    return removeSeedDir(this.paths.dir);
  }

  private bootstrapEntities(): {
    readonly cardA: CardId;
    readonly cardG: CardId;
    readonly cardOther: CardId;
    readonly planA: PlanId;
    readonly planG: PlanId;
  } {
    this.storeBundle.identities().upsertUser(OWNER_VIEWER.user, this.clock.now().getTime());
    const cardA = this.makeCard("ca", "Plan Card");
    const cardG = this.makeCard("cg", "Guard Card");
    const cardOther = this.makeCard("co", "Other Card");
    const planA = asPlanId(padId("pa", this.hooks.seed, ONE));
    const planG = asPlanId(padId("pg", this.hooks.seed, ONE));
    const at = this.clock.nextIso();
    this.storeBundle.plans().open({ at, by: { id: OWNER_ID, kind: "owner" }, cardId: cardA, id: planA, repo: null });
    this.storeBundle.plans().open({ at, by: { id: OWNER_ID, kind: "owner" }, cardId: cardG, id: planG, repo: null });
    return { cardA, cardG, cardOther, planA, planG };
  }

  private makeCard(prefix: string, title: string): CardId {
    return createSimCard({
      cardKey: asCardId(padId(prefix, this.hooks.seed, ONE)),
      clock: () => this.clock,
      stores: this.storeBundle,
      title,
    });
  }

  private makeJudge(): JudgeRouter {
    return buildSimJudgeRouter({
      clock: () => this.clock,
      getProgram: this.hooks.getProgram,
      nextId: (prefix) => this.nextId(prefix),
      runner: () => this.judgeRunner,
      scheduler: () => this.scheduler,
      shouldCrashAfterCommit: this.hooks.shouldCrashAfterCommit,
      stores: this.storeBundle,
    });
  }

  private makeStations(): BuiltStations {
    return buildSimStations({
      clock: () => this.clock,
      launcher: () => this.launcher,
      mint: () => {
        this.mintSeq += ONE;
        const runId = asRunId(padId("rn", this.hooks.seed, this.mintSeq));
        const token = padId("tk", this.hooks.seed, this.mintSeq);
        this.mintedTokens.set(runId, token);
        return { runId, token };
      },
      onJudgeWoken: (): void => {
        this.judge.notify();
      },
      scheduler: () => this.scheduler,
      stores: this.storeBundle,
    });
  }
}

function createAgentsRuntime(hooks: RuntimeHooks): AgentsRuntime {
  return new AgentsRuntime(hooks);
}

export { createAgentsRuntime };
export type { AgentsRuntime };
