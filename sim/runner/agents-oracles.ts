import { PLAN_LOOP, hasOpenBlocker } from "../../modules/plans/index.ts";
import type { PlanId, PlanState, WorkPause, WorkRun } from "../../modules/plans/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { JudgeGrant } from "../../modules/judge/index.ts";
import { nonSetupConsecutiveFails } from "./agents-trace.ts";

const PAUSE_AFTER = PLAN_LOOP.failuresToPause;

interface PlanOracleInput {
  readonly action: string;
  readonly escalated: boolean;
  readonly planState: PlanState;
  readonly seed: number;
}

interface GuardOracleInput {
  readonly action: string;
  readonly activePauses: readonly WorkPause[];
  readonly cardId: CardId;
  readonly grant: JudgeGrant;
  readonly guardRuns: readonly WorkRun[];
  readonly liftTimestamps: readonly string[];
  readonly planId: PlanId;
  readonly seed: number;
  readonly startedWhilePaused: boolean;
  readonly wrongCardReturned: boolean;
}

function isSubmittedStatus(status: PlanState["plan"]["status"]): boolean {
  return status === "pending_approval" || status === "approved";
}

function checkAgentsPlanOracles(input: PlanOracleInput): string[] {
  const { action, escalated, planState, seed } = input;
  const violations: string[] = [];
  const rev = planState.plan.currentRev;
  const blockerOpen = hasOpenBlocker(planState, rev);
  if (isSubmittedStatus(planState.plan.status) && blockerOpen) {
    violations.push(
      `seed ${String(seed)} [${action}]: INV-029 ${planState.plan.status} plan has open blocker on rev ${String(rev)}`,
    );
  }
  if (escalated && !blockerOpen) {
    violations.push(`seed ${String(seed)} [${action}]: INV-031 escalated without an open blocker`);
  }
  return violations;
}

function checkPauseOracles(input: GuardOracleInput): string[] {
  const { action, activePauses, cardId, guardRuns, liftTimestamps, seed, startedWhilePaused } = input;
  const violations: string[] = [];
  if (startedWhilePaused) {
    violations.push(`seed ${String(seed)} [${action}]: INV-032 run started while card or host was paused`);
  }
  const fails = nonSetupConsecutiveFails(guardRuns, liftTimestamps);
  const cardPaused = activePauses.some((pause) => pause.scope === "card" && pause.key === cardId);
  if (fails >= PAUSE_AFTER && !cardPaused) {
    violations.push(`seed ${String(seed)} [${action}]: INV-032 ${String(fails)} failures without card pause`);
  }
  return violations;
}

function checkGateOracles(input: GuardOracleInput): string[] {
  const { action, grant, seed, wrongCardReturned } = input;
  const violations: string[] = [];
  if (wrongCardReturned) {
    violations.push(`seed ${String(seed)} [${action}]: INV-033 gate returned another card's chat entry`);
  }
  if (grant.meter.spent() > PLAN_LOOP.chatBudgetTokens) {
    violations.push(
      `seed ${String(seed)} [${action}]: INV-034 gate spent ${String(grant.meter.spent())} > ${String(PLAN_LOOP.chatBudgetTokens)}`,
    );
  }
  return violations;
}

function checkAgentsGuardOracles(input: GuardOracleInput): string[] {
  return [...checkPauseOracles(input), ...checkGateOracles(input)];
}

export { checkAgentsGuardOracles, checkAgentsPlanOracles };
export type { GuardOracleInput, PlanOracleInput };
