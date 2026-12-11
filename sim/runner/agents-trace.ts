import type { JudgeGate, JudgeGrant } from "../../modules/judge/index.ts";
import { PLAN_LOOP, hasOpenBlocker } from "../../modules/plans/index.ts";
import type { PlanState, StoredSessionFacts, WorkPause, WorkRequest, WorkRun } from "../../modules/plans/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { classifyFailure } from "../../modules/dispatcher/index.ts";

const ZERO = 0;
const ONE = 1;
const ADVISORY_FIELD = "warning";
const ESCALATION_TEXT_PATTERN = /blocker needs you/iu;

interface EscalationChatEntry {
  readonly authorLogin: string;
  readonly createdAt: string;
  readonly text: string;
}

type ProgramKind = "claude" | "pi";
type PlanTraceStatus = "draft" | "escalated" | "pending_approval";

interface AgentsPlanTraceState {
  readonly [ADVISORY_FIELD]: boolean;
  readonly answers: number;
  readonly blocker: boolean;
  readonly ctxBig: boolean;
  readonly executor: ProgramKind;
  readonly resumed: boolean;
  readonly run: "none" | "planner";
  readonly status: PlanTraceStatus;
  readonly storedExec: ProgramKind;
  readonly streak: number;
  readonly verified: boolean;
}

interface AgentsGuardTraceState {
  readonly cardPaused: boolean;
  readonly fails: number;
  readonly grantLive: boolean;
  readonly hostPaused: boolean;
  readonly injected: boolean;
  readonly lateCalled: boolean;
  readonly retries: number;
  readonly run: "none" | "running";
  readonly starts: number;
  readonly used: number;
}

interface AgentsTraceEntry<State> {
  readonly action: string | null;
  readonly state: State;
}

interface PlanProjectionInput {
  readonly chatEntries: readonly EscalationChatEntry[];
  readonly executor: ProgramKind;
  readonly lastSession: StoredSessionFacts | null;
  readonly planState: PlanState;
  readonly runs: readonly WorkRun[];
  readonly work: readonly WorkRequest[];
}

interface GuardProjectionInput {
  readonly activePauses: readonly WorkPause[];
  readonly cardId: CardId;
  readonly gate: Readonly<Pick<JudgeGate, "check">>;
  readonly grant: JudgeGrant;
  readonly guardRuns: readonly WorkRun[];
  readonly injected: boolean;
  readonly lateCalled: boolean;
  readonly liftTimestamps: readonly string[];
}

function asProgramKind(raw: string | null | undefined): ProgramKind {
  if (raw === "claude") {
    return "claude";
  }
  return "pi";
}

function latestEscalationDecisionAt(planState: PlanState): string | null {
  let latest: string | null = null;
  for (const decision of planState.decisions) {
    if (decision.kind === "decide_escalation" && (latest === null || decision.at > latest)) {
      latest = decision.at;
    }
  }
  return latest;
}

function hasPersistedEscalation(entries: readonly EscalationChatEntry[], planState: PlanState): boolean {
  const resetAt = latestEscalationDecisionAt(planState);
  return entries.some(
    (entry) =>
      entry.authorLogin === "waiter" &&
      ESCALATION_TEXT_PATTERN.test(entry.text) &&
      (resetAt === null || entry.createdAt > resetAt),
  );
}

function blockedStreakFrom(planState: PlanState): number {
  const resetAt = latestEscalationDecisionAt(planState);
  const recent = planState.validations.filter((item) => resetAt === null || item.at > resetAt);
  let streak = ZERO;
  for (const validation of recent.toReversed()) {
    if (validation.verdict !== "not_ready") {
      break;
    }
    streak += ONE;
  }
  return streak;
}

function currentRevHasAdvisory(planState: PlanState): boolean {
  const rev = planState.plan.currentRev;
  return planState.validations
    .filter((validation) => validation.rev === rev)
    .some((validation) => validation.findings.some((finding) => finding.level === "warning"));
}

function currentRevVerified(planState: PlanState): boolean {
  const rev = planState.plan.currentRev;
  return planState.validations.some((validation) => validation.rev === rev);
}

function latestStartedPlannerResumed(runs: readonly WorkRun[], work: readonly WorkRequest[]): boolean {
  const plannerRuns = runs.filter((run) => run.role === "planner");
  const latestRun = plannerRuns[plannerRuns.length - ONE];
  if (!latestRun) {
    return false;
  }
  const req = work.find((item) => item.id === latestRun.workId);
  if (!req) {
    return false;
  }
  return req.resumeFrom !== null;
}

function planStatusFrom(planState: PlanState, escalated: boolean): PlanTraceStatus {
  if (planState.plan.status === "pending_approval") {
    return "pending_approval";
  }
  if (escalated) {
    return "escalated";
  }
  return "draft";
}

function planRunLabel(active: boolean): "none" | "planner" {
  if (active) {
    return "planner";
  }
  return "none";
}

function guardRunLabel(active: boolean): "none" | "running" {
  if (active) {
    return "running";
  }
  return "none";
}

function isContextBig(lastSession: StoredSessionFacts | null): boolean {
  if (lastSession === null) {
    return false;
  }
  const tokens = lastSession.contextTokens;
  if (tokens === null) {
    return false;
  }
  return tokens >= PLAN_LOOP.resumeCapTokens;
}

function storedExecOf(lastSession: StoredSessionFacts | null): ProgramKind {
  if (lastSession === null) {
    return "pi";
  }
  return asProgramKind(lastSession.executor);
}

function projectAgentsPlanState(input: PlanProjectionInput): AgentsPlanTraceState {
  const { chatEntries, executor, lastSession, planState, runs, work } = input;
  const rev = planState.plan.currentRev;
  const activePlanner = runs.some((run) => run.role === "planner" && run.endedAt === null);
  const answers = planState.decisions.filter((decision) => decision.kind === "decide_escalation").length;
  const escalated = hasPersistedEscalation(chatEntries, planState);
  return {
    [ADVISORY_FIELD]: currentRevHasAdvisory(planState),
    answers,
    blocker: hasOpenBlocker(planState, rev),
    ctxBig: isContextBig(lastSession),
    executor,
    resumed: latestStartedPlannerResumed(runs, work),
    run: planRunLabel(activePlanner),
    status: planStatusFrom(planState, escalated),
    storedExec: storedExecOf(lastSession),
    streak: blockedStreakFrom(planState),
    verified: currentRevVerified(planState),
  };
}

function isNonSetupFailure(run: WorkRun): boolean {
  return run.outcome === "failed" && classifyFailure(run.concern) !== "setup";
}

function isSuccessOutcome(run: WorkRun): boolean {
  return run.outcome === "clean" || run.outcome === "concern";
}

function nonSetupConsecutiveFails(runs: readonly WorkRun[], liftTimestamps: readonly string[]): number {
  const latestLift = liftTimestamps[liftTimestamps.length - ONE] ?? null;
  const ended = runs.filter((run) => run.endedAt !== null && (latestLift === null || run.endedAt > latestLift));
  let fails = ZERO;
  for (const run of ended.toReversed()) {
    if (isSuccessOutcome(run)) {
      break;
    }
    if (isNonSetupFailure(run)) {
      fails += ONE;
    }
  }
  return fails;
}

function budgetUnitFor(spentTokens: number): number {
  return Math.max(ONE, Math.ceil(spentTokens / PLAN_LOOP.chatPushTokens));
}

function projectAgentsGuardState(input: GuardProjectionInput): AgentsGuardTraceState {
  const { activePauses, cardId, gate, grant, guardRuns, injected, lateCalled, liftTimestamps } = input;
  const cardPaused = activePauses.some((pause) => pause.scope === "card" && pause.key === cardId);
  const hostPaused = activePauses.some((pause) => pause.scope === "host");
  const running = guardRuns.some((run) => run.endedAt === null);
  return {
    cardPaused,
    fails: nonSetupConsecutiveFails(guardRuns, liftTimestamps),
    grantLive: gate.check(grant) === null,
    hostPaused,
    injected,
    lateCalled,
    retries: liftTimestamps.length,
    run: guardRunLabel(running),
    starts: guardRuns.length,
    used: budgetUnitFor(grant.meter.spent()),
  };
}

export {
  budgetUnitFor,
  hasPersistedEscalation,
  nonSetupConsecutiveFails,
  projectAgentsGuardState,
  projectAgentsPlanState,
};
export type {
  AgentsGuardTraceState,
  AgentsPlanTraceState,
  AgentsTraceEntry,
  GuardProjectionInput,
  PlanProjectionInput,
  ProgramKind,
};
