import type { AgentsGuardTraceState, AgentsPlanTraceState, AgentsTraceEntry } from "./agents-trace.ts";

const ZERO = 0;
const ONE = 1;

interface AgentsCoverage {
  blockedThreeInARow: number;
  budgetRefusal: number;
  callAfterExpiry: number;
  contextAtOrOverCap: number;
  crashAfterDecideCommit: number;
  deadlineStop2h: number;
  forceSubmitRefused: number;
  otherCardRead: number;
  ownerAnswer: number;
  programSwitch: number;
  setupFailureAtExit: number;
  setupFailureAtLaunch: number;
  setupFailureInRun: number;
  threeFailuresCardPause: number;
  uploadOver20Mb: number;
}

type AgentsBrokenGuard =
  | "allow-blocked-submit"
  | "allow-paused-claim"
  | "leak-other-card"
  | "skip-2h-stop"
  | "skip-budget-cap"
  | "skip-escalation-post";

interface AgentsSeedOptions {
  readonly brokenGuard?: AgentsBrokenGuard | undefined;
}

interface AgentsSeedOutcome {
  readonly coverage: Readonly<AgentsCoverage>;
  readonly guardTrace: readonly AgentsTraceEntry<AgentsGuardTraceState>[];
  readonly planTrace: readonly AgentsTraceEntry<AgentsPlanTraceState>[];
  readonly seed: number;
  readonly violations: readonly string[];
}

function emptyAgentsCoverage(): AgentsCoverage {
  return {
    blockedThreeInARow: ZERO,
    budgetRefusal: ZERO,
    callAfterExpiry: ZERO,
    contextAtOrOverCap: ZERO,
    crashAfterDecideCommit: ZERO,
    deadlineStop2h: ZERO,
    forceSubmitRefused: ZERO,
    otherCardRead: ZERO,
    ownerAnswer: ZERO,
    programSwitch: ZERO,
    setupFailureAtExit: ZERO,
    setupFailureAtLaunch: ZERO,
    setupFailureInRun: ZERO,
    threeFailuresCardPause: ZERO,
    uploadOver20Mb: ZERO,
  };
}

function sumAgentsCoverage(total: Readonly<AgentsCoverage>, part: Readonly<AgentsCoverage>): AgentsCoverage {
  return {
    blockedThreeInARow: total.blockedThreeInARow + part.blockedThreeInARow,
    budgetRefusal: total.budgetRefusal + part.budgetRefusal,
    callAfterExpiry: total.callAfterExpiry + part.callAfterExpiry,
    contextAtOrOverCap: total.contextAtOrOverCap + part.contextAtOrOverCap,
    crashAfterDecideCommit: total.crashAfterDecideCommit + part.crashAfterDecideCommit,
    deadlineStop2h: total.deadlineStop2h + part.deadlineStop2h,
    forceSubmitRefused: total.forceSubmitRefused + part.forceSubmitRefused,
    otherCardRead: total.otherCardRead + part.otherCardRead,
    ownerAnswer: total.ownerAnswer + part.ownerAnswer,
    programSwitch: total.programSwitch + part.programSwitch,
    setupFailureAtExit: total.setupFailureAtExit + part.setupFailureAtExit,
    setupFailureAtLaunch: total.setupFailureAtLaunch + part.setupFailureAtLaunch,
    setupFailureInRun: total.setupFailureInRun + part.setupFailureInRun,
    threeFailuresCardPause: total.threeFailuresCardPause + part.threeFailuresCardPause,
    uploadOver20Mb: total.uploadOver20Mb + part.uploadOver20Mb,
  };
}

const REQUIRED_SWEEP_FLOORS: readonly (keyof AgentsCoverage)[] = [
  "blockedThreeInARow",
  "programSwitch",
  "contextAtOrOverCap",
  "uploadOver20Mb",
  "setupFailureAtLaunch",
  "setupFailureInRun",
  "setupFailureAtExit",
  "deadlineStop2h",
  "budgetRefusal",
  "otherCardRead",
  "callAfterExpiry",
  "crashAfterDecideCommit",
  "threeFailuresCardPause",
  "forceSubmitRefused",
  "ownerAnswer",
];

export { ONE, REQUIRED_SWEEP_FLOORS, ZERO, emptyAgentsCoverage, sumAgentsCoverage };
export type { AgentsBrokenGuard, AgentsCoverage, AgentsSeedOptions, AgentsSeedOutcome };
