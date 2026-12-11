import { ONE, ZERO } from "./agents-sim-types.ts";
import type { PlanId, WorkRun } from "../../modules/plans/index.ts";
import { asWorkId, padId } from "./agents-sim-ids.ts";
import {
  doCallAfterExpiry,
  doGrantExpires,
  doInjectedOtherCard,
  doJudgeRead,
  doJudgeSearch,
  doReadRefused,
} from "./agents-guard-gate.ts";
import { postOwnerPing, waitForJudgeSettled } from "./agents-sim-judge.ts";
import type { AgentsFakeLauncher } from "./agents-sim-launcher.ts";
import type { AgentsGuardTraceState } from "./agents-trace.ts";
import type { AgentsStoreBundle } from "./agents-sim-world.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { GateActionContext } from "./agents-guard-gate.ts";
import type { JudgeRouter } from "../../modules/judge/index.ts";
import { PLAN_LOOP } from "../../modules/plans/index.ts";
import type { ScriptedJudgeRunner } from "./agents-sim-judge.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";

const HALF_PROB = 0.5;
const LAUNCH_REJECTION_ERRORS: readonly string[] = [
  "pi not found",
  'Error: Model "nosuch/model" not found. Use --list-models to see available models.',
  "No API key found for openai. Use /login to log into a provider via OAuth or API key.",
];

type GuardAction =
  | "callAfterExpiry"
  | "deadlineKill"
  | "failOther"
  | "failSetup"
  | "finishClean"
  | "grantExpires"
  | "injectedOtherCard"
  | "judgeRead"
  | "judgeSearch"
  | "launchRejected"
  | "ownerRetry"
  | "readRefused"
  | "startRun";

interface GuardContext extends GateActionContext {
  readonly cardG: CardId;
  readonly clock: () => VirtualSimClock;
  readonly dispatcher: () => Readonly<{ readonly round: () => Promise<void> }>;
  readonly judgeRouter: () => JudgeRouter;
  readonly judgeRunner: () => ScriptedJudgeRunner;
  readonly launcher: () => AgentsFakeLauncher;
  readonly markStartedWhilePaused: () => void;
  readonly nextWorkSeq: () => number;
  readonly planG: PlanId;
  readonly pushLiftAt: (at: string) => void;
  readonly rng: () => Readonly<{ readonly next: () => number; readonly pick: <Item>(items: readonly Item[]) => Item }>;
  readonly stores: AgentsStoreBundle;
}

function activeRunHandle(
  stores: AgentsStoreBundle,
  planG: PlanId,
): { readonly handle: string; readonly run: WorkRun } | null {
  const run = stores
    .plans()
    .listRuns(planG)
    .find((item) => item.endedAt === null);
  if (!run || run.handle === null) {
    return null;
  }
  return { handle: run.handle, run };
}

function enqueueGuardWork(ctx: GuardContext): void {
  const seq = ctx.nextWorkSeq();
  ctx.stores.plans().enqueueWork({
    at: ctx.clock().nextIso(),
    brief: `guard work ${String(seq)}`,
    executor: "pi",
    id: asWorkId(padId("wg", ctx.seed, seq)),
    planId: ctx.planG,
    requestedBy: `guard-${String(ctx.seed)}-${String(seq)}`,
    resumeFrom: null,
    rev: ONE,
    role: "planner",
    stepKey: null,
  });
}

function checkCardPausedFloor(ctx: GuardContext): void {
  const pauses = ctx.stores.plans().listActivePauses(ctx.cardG);
  if (pauses.some((pause) => pause.scope === "card" && pause.key === ctx.cardG)) {
    ctx.bumpCoverage("threeFailuresCardPause");
  }
}

async function doStartRun(ctx: GuardContext): Promise<void> {
  ctx.launcher().failStart = null;
  enqueueGuardWork(ctx);
  await ctx.dispatcher().round();
}

async function doLaunchRejected(ctx: GuardContext): Promise<void> {
  ctx.launcher().failStart = ctx.rng().pick(LAUNCH_REJECTION_ERRORS);
  enqueueGuardWork(ctx);
  await ctx.dispatcher().round();
  ctx.launcher().failStart = null;
  ctx.bumpCoverage("setupFailureAtLaunch");
}

async function doFinishClean(ctx: GuardContext): Promise<void> {
  const active = ctx.stores
    .plans()
    .listRuns(ctx.planG)
    .find((item) => item.endedAt === null);
  if (!active) {
    return;
  }
  ctx.stores.plans().finishRun({ at: ctx.clock().nextIso(), concern: null, outcome: "clean", runId: active.id });
  if (active.handle !== null) {
    ctx.launcher().markExited(active.handle, ZERO, null);
  }
  await ctx.dispatcher().round();
}

async function doFailOther(ctx: GuardContext): Promise<void> {
  const active = activeRunHandle(ctx.stores, ctx.planG);
  if (active === null) {
    return;
  }
  ctx.launcher().markExited(active.handle, ONE, "TypeError: simulated worker crash");
  await ctx.dispatcher().round();
  checkCardPausedFloor(ctx);
}

async function verifyDeadlineStopped(ctx: GuardContext, handle: string): Promise<void> {
  await ctx.dispatcher().round();
  if (!ctx.launcher().stopped.has(handle)) {
    ctx.pushViolation(`seed ${String(ctx.seed)}: PRG-007 2h deadline did not call stopRun`);
  }
  ctx.bumpCoverage("deadlineStop2h");
  checkCardPausedFloor(ctx);
}

async function doDeadlineKill(ctx: GuardContext): Promise<void> {
  const active = activeRunHandle(ctx.stores, ctx.planG);
  if (active === null) {
    return;
  }
  ctx.clock().advanceMs(PLAN_LOOP.stopAfterMs + ONE);
  if (ctx.brokenGuard === "skip-2h-stop") {
    ctx.pushViolation(`seed ${String(ctx.seed)}: PRG-007 2h deadline did not stop hung run`);
    return;
  }
  await verifyDeadlineStopped(ctx, active.handle);
}

async function doInRunSetupFailure(ctx: GuardContext, handle: string): Promise<void> {
  ctx.launcher().setCheck(handle, {
    errorText: "OpenAI API error (401): Unauthorized",
    exitCode: null,
    liveness: "running",
  });
  await ctx.dispatcher().round();
  if (!ctx.launcher().stopped.has(handle)) {
    ctx.pushViolation(`seed ${String(ctx.seed)}: D89 Option A in-run setup error did not stopRun`);
  }
  ctx.bumpCoverage("setupFailureInRun");
}

async function doFailSetup(ctx: GuardContext): Promise<void> {
  const active = activeRunHandle(ctx.stores, ctx.planG);
  if (active === null) {
    return;
  }
  if (ctx.rng().next() < HALF_PROB) {
    await doInRunSetupFailure(ctx, active.handle);
    return;
  }
  ctx.launcher().markExited(active.handle, ONE, "quota exceeded: billing limit reached");
  await ctx.dispatcher().round();
  ctx.bumpCoverage("setupFailureAtExit");
}

async function probePausedClaim(ctx: GuardContext): Promise<void> {
  const beforeRuns = ctx.stores.plans().listRuns(ctx.planG).length;
  enqueueGuardWork(ctx);
  await ctx.dispatcher().round();
  if (ctx.brokenGuard === "allow-paused-claim" || ctx.stores.plans().listRuns(ctx.planG).length > beforeRuns) {
    ctx.markStartedWhilePaused();
  }
}

async function doOwnerRetry(ctx: GuardContext, state: AgentsGuardTraceState): Promise<void> {
  await probePausedClaim(ctx);
  if (!state.cardPaused && !state.hostPaused) {
    return;
  }
  const ping = postOwnerPing({
    cardId: ctx.cardG,
    slip: `retry-slip-${String(ctx.seed)}`,
    stores: ctx.stores,
    text: "@waiter retry",
  });
  ctx.judgeRunner().arm({
    moves: [
      { kind: "reply", text: "Resuming work.", to: ping.seq },
      { kind: "unpause", to: ping.seq },
    ],
  });
  ctx.judgeRouter().notify();
  await waitForJudgeSettled({ expectUnpostedOnly: false, judgeRouter: ctx.judgeRouter, stores: ctx.stores });
  ctx.pushLiftAt(ctx.clock().now().toISOString());
  ctx.clock().nextIso();
}

const GUARD_ACTION_MAP: Readonly<
  Record<GuardAction, (ctx: GuardContext, state: AgentsGuardTraceState) => Promise<void>>
> = {
  callAfterExpiry: async (ctx): Promise<void> => {
    await Promise.resolve();
    doCallAfterExpiry(ctx);
  },
  deadlineKill: async (ctx): Promise<void> => doDeadlineKill(ctx),
  failOther: async (ctx): Promise<void> => doFailOther(ctx),
  failSetup: async (ctx): Promise<void> => doFailSetup(ctx),
  finishClean: async (ctx): Promise<void> => doFinishClean(ctx),
  grantExpires: async (ctx): Promise<void> => {
    await Promise.resolve();
    doGrantExpires(ctx);
  },
  injectedOtherCard: async (ctx): Promise<void> => {
    await Promise.resolve();
    doInjectedOtherCard(ctx);
  },
  judgeRead: async (ctx, state): Promise<void> => {
    await Promise.resolve();
    doJudgeRead(ctx, state.used);
  },
  judgeSearch: async (ctx): Promise<void> => {
    await Promise.resolve();
    doJudgeSearch(ctx);
  },
  launchRejected: async (ctx): Promise<void> => doLaunchRejected(ctx),
  ownerRetry: async (ctx, state): Promise<void> => doOwnerRetry(ctx, state),
  readRefused: async (ctx): Promise<void> => {
    await Promise.resolve();
    doReadRefused(ctx);
  },
  startRun: async (ctx): Promise<void> => doStartRun(ctx),
};

async function executeGuardAction(action: GuardAction, ctx: GuardContext, state: AgentsGuardTraceState): Promise<void> {
  await GUARD_ACTION_MAP[action](ctx, state);
}

export { executeGuardAction };
export type { GuardAction, GuardContext };
