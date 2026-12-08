import type { E2eActionName, E2eCoverage, E2eRunStatus, ModelState } from "./plans-move-e2e-types.ts";
import { MAILBOX_WIRE_KEY, MAX_CRASHES, MAX_RUNS, ZERO, isDoneState } from "./plans-move-e2e-types.ts";
import { isEndedRunStatus } from "./plans-move-e2e-state.ts";

function isLiveRunOnHost(state: Readonly<ModelState>): boolean {
  return state.tokenActive && state.pidAlive && state.runPort === state.hostPort;
}

function isActiveRunStatus(status: E2eRunStatus): boolean {
  return status === "starting" || status === "running";
}

function collectRunningActions(state: Readonly<ModelState>): E2eActionName[] {
  if (state.workRole === "planner") {
    return ["workerFinishClean", "workerFinishConcern"];
  }
  return ["workerFinishClean"];
}

function collectActiveRunActions(state: Readonly<ModelState>): E2eActionName[] {
  if (!isLiveRunOnHost(state)) {
    return [];
  }
  if (state.runStatus === "starting") {
    return ["workerStart"];
  }
  if (state.runStatus === "running") {
    return collectRunningActions(state);
  }
  return [];
}

function collectKillActions(state: Readonly<ModelState>): E2eActionName[] {
  if (!isActiveRunStatus(state.runStatus)) {
    return [];
  }
  if (state.pidAlive && state.runPort === state.hostPort) {
    return ["terminalKilled"];
  }
  if (!state.pidAlive) {
    return ["dispatcherFollowKill"];
  }
  return [];
}

function canAttemptStaleToken(state: Readonly<ModelState>, coverage: Readonly<E2eCoverage>): boolean {
  return state.runId > ZERO && !state.tokenActive && !state.badTokenAccepted && coverage.staleRejected === ZERO;
}

function canAttemptCrossPlan(state: Readonly<ModelState>, coverage: Readonly<E2eCoverage>): boolean {
  return state.tokenActive && !state.crossPlanAccepted && coverage.crossPlanRejected === ZERO;
}

function collectSecurityActions(state: Readonly<ModelState>, coverage: Readonly<E2eCoverage>): E2eActionName[] {
  const actions: E2eActionName[] = [];
  if (canAttemptStaleToken(state, coverage)) {
    actions.push("staleTokenAttempt");
  }
  if (canAttemptCrossPlan(state, coverage)) {
    actions.push("crossPlanAttempt");
  }
  return actions;
}

function collectTriggerActions(state: Readonly<ModelState>): E2eActionName[] {
  const actions: E2eActionName[] = [];
  if (isEndedRunStatus(state.runStatus) && state.triggerEmittedForRun < state.runId) {
    actions.push("dispatcherEmitTrigger");
  }
  if (state.triggerPending) {
    actions.push("routerHandleTrigger");
  }
  return actions;
}

function collectMailboxAndDispatchActions(state: Readonly<ModelState>): E2eActionName[] {
  const actions: E2eActionName[] = [];
  if (state[MAILBOX_WIRE_KEY] === "none") {
    actions.push("judgeDecidesPlan");
  }
  if (state[MAILBOX_WIRE_KEY] === "pending") {
    actions.push("replayOutbox");
  }
  if (state.workStatus === "requested" && state.activeRuns < MAX_RUNS) {
    actions.push("dispatcherStart");
  }
  return actions;
}

function enabledE2eActions(state: Readonly<ModelState>, coverage: Readonly<E2eCoverage>): E2eActionName[] {
  if (!state.up) {
    return ["boardStarts"];
  }
  const actions: E2eActionName[] = [
    ...collectMailboxAndDispatchActions(state),
    ...collectActiveRunActions(state),
    ...collectKillActions(state),
    ...collectSecurityActions(state, coverage),
    ...collectTriggerActions(state),
  ];
  if (state.crashes < MAX_CRASHES && state[MAILBOX_WIRE_KEY] !== "none" && !isDoneState(state)) {
    actions.push("hostCrash");
  }
  return actions;
}

export { enabledE2eActions };
