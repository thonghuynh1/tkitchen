import type { AgentsPlanTraceState } from "./agents-trace.ts";
import { ONE } from "./agents-sim-types.ts";
import { PLAN_LOOP } from "../../modules/plans/index.ts";

type PlanActionName =
  | "changeProgram"
  | "escalate"
  | "forceSubmitRefused"
  | "judgeRevise"
  | "ownerAnswers"
  | "plannerSaveBig"
  | "plannerSaveSmall"
  | "submit"
  | "verifyBlocker"
  | "verifyClean"
  | "verifyWarning";

const BLOCKED_LIMIT = PLAN_LOOP.blockedChecks;
const CLEAN_FINISH_STEP = 16;
const OWNER_ANSWERS_CAP = 1;

function isPlanTerminal(state: AgentsPlanTraceState): boolean {
  return state.status === "pending_approval" || (state.status === "escalated" && state.answers >= OWNER_ANSWERS_CAP);
}

function blockedDraftActions(state: AgentsPlanTraceState, rev: number, forceTriedAtRev: number): PlanActionName[] {
  const actions: PlanActionName[] = [];
  if (forceTriedAtRev < rev) {
    actions.push("forceSubmitRefused");
  }
  if (state.streak < BLOCKED_LIMIT && state.run === "none") {
    actions.push("judgeRevise", "judgeRevise");
  }
  if (state.streak >= BLOCKED_LIMIT) {
    actions.push("escalate", "escalate");
  }
  return actions;
}

function unverifiedDraftActions(step: number): PlanActionName[] {
  if (step >= CLEAN_FINISH_STEP) {
    return ["verifyClean"];
  }
  return ["verifyClean", "verifyWarning", "verifyBlocker", "verifyBlocker", "verifyBlocker"];
}

function verifiedDraftActions(state: AgentsPlanTraceState, rev: number, forceTriedAtRev: number): PlanActionName[] {
  if (state.blocker) {
    return blockedDraftActions(state, rev, forceTriedAtRev);
  }
  return ["submit", "submit"];
}

function draftPlanActions(
  state: AgentsPlanTraceState,
  meta: Readonly<{ readonly forceTriedAtRev: number; readonly rev: number; readonly step: number }>,
): PlanActionName[] {
  if (state.status !== "draft") {
    return [];
  }
  if (state.verified) {
    return verifiedDraftActions(state, meta.rev, meta.forceTriedAtRev);
  }
  if (state.run === "none") {
    return unverifiedDraftActions(meta.step);
  }
  return [];
}

function extraPlanActions(state: AgentsPlanTraceState, execChanged: boolean): PlanActionName[] {
  const actions: PlanActionName[] = [];
  if (!execChanged && state.run === "none") {
    actions.push("changeProgram");
  }
  if (state.run === "planner") {
    actions.push("plannerSaveSmall", "plannerSaveBig");
  }
  return actions;
}

function enabledPlanActions(
  state: AgentsPlanTraceState,
  meta: Readonly<{
    readonly execChanged: boolean;
    readonly forceTriedAtRev: number;
    readonly rev: number;
    readonly step: number;
  }>,
): PlanActionName[] {
  const actions: PlanActionName[] = [...draftPlanActions(state, meta), ...extraPlanActions(state, meta.execChanged)];
  if (state.status === "escalated" && state.answers < OWNER_ANSWERS_CAP) {
    actions.push("ownerAnswers");
  }
  return actions;
}

function parseSeedCount(rawCount: string, defaultCount: number): number {
  if (/^\d+$/u.test(rawCount)) {
    return Math.max(ONE, Math.trunc(Number(rawCount)));
  }
  return defaultCount;
}

function agentsSeedsFromEnv(defaultCount: number): readonly number[] {
  const { env } = process;
  const single = (env["DST_SEED"] ?? "").trim();
  if (/^\d+$/u.test(single)) {
    return [Math.trunc(Number(single))];
  }
  const count = parseSeedCount((env["DST_SEEDS"] ?? "").trim(), defaultCount);
  const seeds: number[] = [];
  for (let seed = ONE; seed <= count; seed += ONE) {
    seeds.push(seed);
  }
  return seeds;
}

function agentsTracingEnabled(): boolean {
  const { env } = process;
  return (env["DST_TRACE_OUT"] ?? "").trim() !== "";
}

export { agentsSeedsFromEnv, agentsTracingEnabled, enabledPlanActions, isPlanTerminal };
export type { PlanActionName };
