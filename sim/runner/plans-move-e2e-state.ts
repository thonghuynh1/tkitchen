import type {
  CardId,
  E2ePlanStatus,
  E2eRunStatus,
  E2eTriggerOutcome,
  E2eWorkRole,
  E2eWorkStatus,
  JudgeSessionKey,
  MailboxStatus,
  ModelState,
  TraceEntry,
} from "./plans-move-e2e-types.ts";
import { MAILBOX_WIRE_KEY, MAX_RUNS, ONE, PLAN_A, ZERO } from "./plans-move-e2e-types.ts";
import type { PlanState, WorkRequest, WorkRun } from "../../modules/plans/index.ts";
import type { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import type { StoreBundle } from "./plans-move-e2e-board.ts";

interface ProjectionInput {
  readonly activeHandle: string | null;
  readonly activeToken: string | null;
  readonly badTokenAccepted: boolean;
  readonly cardId: CardId;
  readonly crashes: number;
  readonly crossPlanAccepted: boolean;
  readonly duplicateTrigger: boolean;
  readonly hostPort: number;
  readonly judgeWoken: boolean;
  readonly lastJudgeSessionId: JudgeSessionKey;
  readonly lastPostedNoteCount: number;
  readonly launcher: () => FakeRunLauncher;
  readonly mechanicalWokeJudge: boolean;
  readonly runPort: number;
  readonly stores: () => StoreBundle;
  readonly trace: readonly TraceEntry[];
  readonly up: boolean;
}

function projectMailboxStatus(lastSessionId: JudgeSessionKey, unpostedCount: number): MailboxStatus {
  if (lastSessionId === "") {
    return "none";
  }
  if (unpostedCount > ZERO) {
    return "pending";
  }
  return "done";
}

function projectWorkStatus(latestWork: Readonly<WorkRequest> | null): E2eWorkStatus {
  if (latestWork === null) {
    return "none";
  }
  if (latestWork.status === "finished") {
    return "done";
  }
  return latestWork.status;
}

function projectWorkRole(latestWork: Readonly<WorkRequest> | null): E2eWorkRole {
  if (latestWork === null) {
    return "none";
  }
  if (latestWork.role === "verifier") {
    return "verifier";
  }
  return "planner";
}

function projectFinishedRunStatus(latestRun: Readonly<WorkRun>): E2eRunStatus {
  if (latestRun.outcome === "concern") {
    return "finished_concern";
  }
  return "finished_clean";
}

function isLiveOrFailedRun(status: WorkRun["status"]): status is "starting" | "running" | "failed" {
  return status === "starting" || status === "running" || status === "failed";
}

function isWorkRequested(latestWork: Readonly<WorkRequest> | null): boolean {
  if (latestWork === null) {
    return false;
  }
  return latestWork.status === "requested";
}

function projectRunStatus(latestWork: Readonly<WorkRequest> | null, latestRun: Readonly<WorkRun> | null): E2eRunStatus {
  if (isWorkRequested(latestWork) || latestRun === null) {
    return "none";
  }
  if (isLiveOrFailedRun(latestRun.status)) {
    return latestRun.status;
  }
  return projectFinishedRunStatus(latestRun);
}

function isStepHeld(latestRun: Readonly<WorkRun> | null): boolean {
  if (latestRun === null) {
    return false;
  }
  return latestRun.status === "running";
}

function isValidatedReady(planState: Readonly<PlanState>): boolean {
  const { currentRev } = planState.plan;
  if (currentRev <= ZERO) {
    return false;
  }
  return planState.validations.some((validation) => validation.rev === currentRev && validation.verdict === "ready");
}

function projectPlanStatus(planState: Readonly<PlanState> | null): E2ePlanStatus {
  if (planState === null) {
    return "draft";
  }
  if (planState.plan.status === "pending_approval") {
    return "pending_approval";
  }
  if (isValidatedReady(planState)) {
    return "verified_ready";
  }
  return "draft";
}

function projectCrashedState(input: ProjectionInput): ModelState {
  const lastEntry = input.trace.at(-ONE) ?? null;
  if (lastEntry === null) {
    throw new Error("missing prior state during crash");
  }
  return { ...lastEntry.state, crashes: input.crashes, up: false };
}

function projectTrigger(stores: StoreBundle): {
  readonly outcome: E2eTriggerOutcome;
  readonly pending: boolean;
} {
  const pendingTrigger = stores.kitchen().unhandledDispatcherTriggers().at(ZERO) ?? null;
  if (pendingTrigger === null) {
    return { outcome: "none", pending: false };
  }
  return { outcome: pendingTrigger.meta.outcome, pending: true };
}

function isTokenActive(stores: StoreBundle, activeToken: string | null): boolean {
  if (activeToken === null) {
    return false;
  }
  return stores.plans().authenticateRunToken({ planId: PLAN_A, token: activeToken }).kind === "ok";
}

function hasNewWaiterNote(input: ProjectionInput): boolean {
  const entries = input.stores().chatStore().listEntriesAfter(input.cardId, ZERO);
  let count = ZERO;
  for (const entry of entries) {
    if (entry.authorId === "waiter" && entry.replyToId === null) {
      count += ONE;
    }
  }
  return count > input.lastPostedNoteCount;
}

function projectE2eState(input: ProjectionInput): ModelState {
  if (!input.up) {
    return projectCrashedState(input);
  }
  const stores = input.stores();
  const works = stores.plans().listWork(PLAN_A);
  const runs = stores.plans().listRuns(PLAN_A);
  const latestWork = works.at(-ONE) ?? null;
  const latestRun = runs.at(-ONE) ?? null;
  const trigger = projectTrigger(stores);
  const pidAlive = input.activeHandle !== null && input.launcher().liveHandles().includes(input.activeHandle);
  return {
    [MAILBOX_WIRE_KEY]: projectMailboxStatus(input.lastJudgeSessionId, stores.kitchen().unpostedSessions().length),
    activeRuns: stores.plans().listActiveRuns().length,
    badTokenAccepted: input.badTokenAccepted,
    chatNotePosted: hasNewWaiterNote(input),
    crashes: input.crashes,
    crossPlanAccepted: input.crossPlanAccepted,
    duplicateTrigger: input.duplicateTrigger,
    hostPort: input.hostPort,
    judgeWoken: input.judgeWoken,
    mechanicalWokeJudge: input.mechanicalWokeJudge,
    pidAlive,
    planStatus: projectPlanStatus(stores.plans().loadState(PLAN_A)),
    runId: runs.length,
    runPort: input.runPort,
    runStatus: projectRunStatus(latestWork, latestRun),
    stepHeld: isStepHeld(latestRun),
    tokenActive: isTokenActive(stores, input.activeToken),
    triggerEmittedForRun: runs.filter((run) => run.triggerEmittedAt !== null).length,
    triggerOutcome: trigger.outcome,
    triggerPending: trigger.pending,
    up: input.up,
    workCount: works.filter((work) => work.requestedBy === input.lastJudgeSessionId).length,
    workRole: projectWorkRole(latestWork),
    workStatus: projectWorkStatus(latestWork),
  };
}

function isEndedRunStatus(status: E2eRunStatus): boolean {
  return status === "finished_clean" || status === "finished_concern" || status === "failed";
}

function isActiveRunsOutOfBounds(activeRuns: number): boolean {
  return activeRuns < ZERO || activeRuns > MAX_RUNS;
}

function checkRunInvariants(prefix: string, state: Readonly<ModelState>): string[] {
  const violations: string[] = [];
  if (isActiveRunsOutOfBounds(state.activeRuns)) {
    violations.push(`${prefix} INV-023 activeRuns=${String(state.activeRuns)}`);
  }
  if (state.badTokenAccepted || state.crossPlanAccepted) {
    violations.push(`${prefix} INV-024 token/scope violation`);
  }
  if (state.workCount > ONE) {
    violations.push(`${prefix} INV-025 workCount=${String(state.workCount)}`);
  }
  return violations;
}

function holdsResourcesAfterEnd(state: Readonly<ModelState>): boolean {
  return isEndedRunStatus(state.runStatus) && (state.tokenActive || state.stepHeld);
}

function checkRoutingInvariants(prefix: string, state: Readonly<ModelState>): string[] {
  const violations: string[] = [];
  if (holdsResourcesAfterEnd(state)) {
    violations.push(`${prefix} INV-026 ended run still holds token/step`);
  }
  if (state.mechanicalWokeJudge || state.duplicateTrigger) {
    violations.push(`${prefix} INV-027 mechanical woke judge or duplicate trigger`);
  }
  return violations;
}

function checkE2eInvariants(seed: number, state: Readonly<ModelState>, label: string): string[] {
  const prefix = `seed ${String(seed)} (${label}):`;
  return [...checkRunInvariants(prefix, state), ...checkRoutingInvariants(prefix, state)];
}

export { checkE2eInvariants, isEndedRunStatus, projectE2eState };
export type { ProjectionInput };
