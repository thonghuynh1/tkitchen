import {
  BASE_REV,
  DRAFT,
  JUDGE_TOKENS,
  ONE,
  PAD_EIGHT,
  PLANNER_SESSION,
  PLAN_A,
  PLAN_B,
  POLICY_VERSION,
  REV_ONE,
  VERIFIER_SESSION,
} from "./plans-move-e2e-types.ts";
import type {
  CardId,
  ChatEntryId,
  E2eActionName,
  E2eCoverage,
  JudgeSessionKey,
  ModelState,
  RunId,
  SessionId,
  TriggerKey,
} from "./plans-move-e2e-types.ts";
import type { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import type { JudgeMove } from "../../modules/judge/index.ts";
import type { StationBundle } from "./plans-move-e2e-stations.ts";
import type { StoreBundle } from "./plans-move-e2e-board.ts";
import { replayUnpostedSessions } from "./plans-move-e2e-stations.ts";

interface ActionContext {
  readonly activeHandle: () => string | null;
  readonly activeRunId: () => RunId | null;
  readonly activeToken: () => string | null;
  readonly bumpCoverage: (key: keyof E2eCoverage) => void;
  readonly cardId: () => CardId;
  readonly closeForCrash: () => void;
  readonly hostPort: () => number;
  readonly incrementCrashes: () => void;
  readonly incrementHostPort: () => void;
  readonly judgeWoken: () => boolean;
  readonly launcher: () => FakeRunLauncher;
  readonly markBadTokenAccepted: () => void;
  readonly markCrossPlanAccepted: () => void;
  readonly markMechanicalWokeJudge: () => void;
  readonly mintedTokenFor: (id: RunId) => string | null;
  readonly pingEntryId: () => ChatEntryId;
  readonly pingTriggerId: () => TriggerKey;
  readonly rebuildAfterCrash: () => void;
  readonly seed: () => number;
  readonly setActiveRun: (runId: RunId, token: string | null, handle: string | null) => void;
  readonly setLastJudgeSessionId: (id: JudgeSessionKey) => void;
  readonly setUp: (up: boolean) => void;
  readonly stations: () => StationBundle;
  readonly stores: () => StoreBundle;
}

interface ActionStepInput {
  readonly action: E2eActionName;
  readonly at: string;
  readonly state: ModelState;
}

type ActionStepFn = (ctx: ActionContext, state: Readonly<ModelState>, at: string) => Promise<void> | void;

function stepJudgeDecidesPlan(ctx: ActionContext, _state: Readonly<ModelState>, at: string): void {
  const sessionId = `judgesim${String(ctx.seed()).padStart(PAD_EIGHT, "0")}`;
  ctx.setLastJudgeSessionId(sessionId);
  const moves: JudgeMove[] = [
    { kind: "reply", text: "Starting planner.", to: ONE },
    { brief: "Draft rev 1", kind: "plan" },
  ];
  const kitchen = ctx.stores().kitchen();
  kitchen.takeHold(ctx.cardId(), sessionId, at);
  kitchen.startSession({
    cardId: ctx.cardId(),
    deadlineAt: "2099-01-01T00:00:00.000Z",
    id: sessionId,
    startedAt: at,
    triggerIds: [ctx.pingTriggerId()],
  });
  const applied = kitchen.applyJudgment({
    dispositions: [
      {
        at,
        consumer: "judge",
        eventId: ctx.pingTriggerId(),
        filtered: false,
        handbacks: [],
        meta: { judgmentId: sessionId, sessionFile: null, tokens: JUDGE_TOKENS },
        outcome: "replied",
        outcomeEventId: null,
        policyVersion: POLICY_VERSION,
        ruleId: "judge-v1",
        thread: `board:${ctx.cardId()}`,
      },
    ],
    movesJson: JSON.stringify(moves),
    now: at,
    sessionFile: null,
    sessionId,
    token: sessionId,
    tokens: JUDGE_TOKENS,
    triggerIds: [ctx.pingTriggerId()],
  });
  if (applied !== "applied") {
    throw new Error("failed to apply judge session in DST");
  }
}

function stepReplayMailbox(ctx: ActionContext, _state: Readonly<ModelState>, at: string): void {
  replayUnpostedSessions({
    at,
    cardId: ctx.cardId(),
    pingEntryId: ctx.pingEntryId(),
    stores: (): StoreBundle => ctx.stores(),
  });
}

async function stepDispatcherStart(ctx: ActionContext): Promise<void> {
  await ctx.stations().dispatcher().round();
  const latest = ctx.stores().plans().listRuns(PLAN_A).at(-ONE) ?? null;
  if (latest !== null) {
    ctx.setActiveRun(latest.id, ctx.mintedTokenFor(latest.id), latest.handle);
  }
}

function sessionForRole(role: ModelState["workRole"]): SessionId {
  if (role === "verifier") {
    return VERIFIER_SESSION;
  }
  return PLANNER_SESSION;
}

function stepRunStart(ctx: ActionContext, state: Readonly<ModelState>, at: string): void {
  const runId = ctx.activeRunId();
  const token = ctx.activeToken();
  if (runId === null || token === null) {
    return;
  }
  const plans = ctx.stores().plans();
  const auth = plans.authenticateRunToken({ planId: PLAN_A, token });
  if (auth.kind !== "ok") {
    throw new Error("expected active token on workerStart");
  }
  plans.startRun(runId, { at, handle: ctx.activeHandle(), sessionFile: sessionForRole(state.workRole) });
}

function applyRoleWork(ctx: ActionContext, state: Readonly<ModelState>, at: string): void {
  const plans = ctx.stores().plans();
  if (state.workRole === "planner") {
    plans.save({
      at,
      baseRev: BASE_REV,
      by: { kind: "agent", sessionId: PLANNER_SESSION },
      draft: DRAFT,
      incorporates: [],
      planId: PLAN_A,
    });
  } else if (state.workRole === "verifier") {
    plans.act({
      action: { concerns: "", kind: "validate", rev: REV_ONE, verdict: "ready" },
      at,
      by: { kind: "agent", sessionId: VERIFIER_SESSION },
      planId: PLAN_A,
    });
  }
}

function stepRunFinishClean(ctx: ActionContext, state: Readonly<ModelState>, at: string): void {
  const runId = ctx.activeRunId();
  const token = ctx.activeToken();
  if (runId === null || token === null) {
    return;
  }
  const plans = ctx.stores().plans();
  const auth = plans.authenticateRunToken({ planId: PLAN_A, token });
  if (auth.kind !== "ok") {
    throw new Error("expected active token on workerFinishClean");
  }
  applyRoleWork(ctx, state, at);
  plans.finishRun({ at, concern: null, outcome: "clean", runId });
}

function stepRunFinishConcern(ctx: ActionContext, _state: Readonly<ModelState>, at: string): void {
  const runId = ctx.activeRunId();
  if (runId === null) {
    return;
  }
  ctx.stores().plans().finishRun({ at, concern: "needs clarification", outcome: "concern", runId });
  ctx.bumpCoverage("concernFlow");
}

function stepTerminalKilled(ctx: ActionContext): void {
  const handle = ctx.activeHandle();
  if (handle !== null) {
    ctx.launcher().kill(handle);
  }
}

function stepDispatcherFollowKill(ctx: ActionContext, _state: Readonly<ModelState>, at: string): void {
  const runId = ctx.activeRunId();
  if (runId === null) {
    return;
  }
  ctx.stores().plans().finishRun({ at, concern: "process exited", outcome: "failed", runId });
  ctx.bumpCoverage("killRecovered");
}

function stepStaleTokenAttempt(ctx: ActionContext): void {
  const token = ctx.activeToken() ?? "revoked-token";
  const auth = ctx.stores().plans().authenticateRunToken({ planId: PLAN_A, token });
  if (auth.kind === "ok") {
    ctx.markBadTokenAccepted();
  } else {
    ctx.bumpCoverage("staleRejected");
  }
}

function stepCrossPlanAttempt(ctx: ActionContext): void {
  const token = ctx.activeToken();
  if (token === null) {
    return;
  }
  const auth = ctx.stores().plans().authenticateRunToken({ planId: PLAN_B, token });
  if (auth.kind === "ok") {
    ctx.markCrossPlanAccepted();
  } else {
    ctx.bumpCoverage("crossPlanRejected");
  }
}

async function stepDispatcherEmitTrigger(ctx: ActionContext): Promise<void> {
  await ctx.stations().dispatcher().round();
}

function isMechanicalTrigger(state: Readonly<ModelState>): boolean {
  if (state.triggerOutcome !== "clean") {
    return false;
  }
  return state.workRole === "planner" || (state.workRole === "verifier" && state.planStatus === "verified_ready");
}

function recordCleanFlow(ctx: ActionContext, state: Readonly<ModelState>): void {
  if (state.triggerOutcome === "clean" && state.workRole === "verifier") {
    ctx.bumpCoverage("cleanFlow");
  }
}

function stepRouterHandleTrigger(ctx: ActionContext, state: Readonly<ModelState>): void {
  const wokeBefore = ctx.judgeWoken();
  const mechanical = isMechanicalTrigger(state);
  ctx.stations().planRouter().drain();
  if (mechanical && !wokeBefore && ctx.judgeWoken()) {
    ctx.markMechanicalWokeJudge();
  }
  recordCleanFlow(ctx, state);
}

function stepHostCrash(ctx: ActionContext): void {
  ctx.setUp(false);
  ctx.incrementCrashes();
  ctx.launcher().killAll();
  ctx.closeForCrash();
}

function stepBoardStarts(ctx: ActionContext, _state: Readonly<ModelState>, at: string): void {
  ctx.setUp(true);
  ctx.incrementHostPort();
  ctx.rebuildAfterCrash();
  ctx.stores().plans().failOrphanedRuns(at);
  ctx.bumpCoverage("crashRecovered");
}

const ACTION_STEPS: Readonly<Record<E2eActionName, ActionStepFn>> = {
  boardStarts: stepBoardStarts,
  crossPlanAttempt: stepCrossPlanAttempt,
  dispatcherEmitTrigger: stepDispatcherEmitTrigger,
  dispatcherFollowKill: stepDispatcherFollowKill,
  dispatcherStart: stepDispatcherStart,
  hostCrash: stepHostCrash,
  judgeDecidesPlan: stepJudgeDecidesPlan,
  replayOutbox: stepReplayMailbox,
  routerHandleTrigger: stepRouterHandleTrigger,
  staleTokenAttempt: stepStaleTokenAttempt,
  terminalKilled: stepTerminalKilled,
  workerFinishClean: stepRunFinishClean,
  workerFinishConcern: stepRunFinishConcern,
  workerStart: stepRunStart,
};

async function stepE2eAction(ctx: ActionContext, input: Readonly<ActionStepInput>): Promise<void> {
  await ACTION_STEPS[input.action](ctx, input.state, input.at);
}

export { stepE2eAction };
export type { ActionContext, ActionStepInput };
