import type { PlanDraft, PlanId, RunId } from "../../modules/plans/index.ts";
import { isPlanId, isRunId } from "../../modules/plans/index.ts";
import { isSessionId, userIdFromGithub } from "../../modules/identities/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { ChatEntryId } from "../../modules/chat/index.ts";
import type { SessionId } from "../../modules/identities/index.ts";
import { isCardId } from "../../modules/cards/index.ts";
import { isChatEntryId } from "../../modules/chat/index.ts";

const ZERO = 0;
const ONE = 1;
const BASE_REV = 0;
const REV_ONE = 1;
const GITHUB_OWNER_ID = 1;
const POLICY_VERSION = 1;
const JUDGE_TOKENS = 5;
const PAD_FOUR = 4;
const PAD_EIGHT = 8;
const CHAT_ID_OFFSET = 1000;
const PORT_BASE = 40_000;
const BASE_MS = Date.parse("2026-12-08T00:00:00.000Z");
const STEP_MS = 1000;
const MAX_RUNS = 1;
const MAX_CRASHES = 1;
const MAX_STEPS = 40;
const MAILBOX_WIRE_KEY = "outbox" as const;
const OWNER = userIdFromGithub(GITHUB_OWNER_ID);

const DRAFT: PlanDraft = {
  body: "Slice 5 DST plan",
  steps: [{ dependsOn: [], key: "step-one", repo: null, substeps: ["implement"], title: "Step One" }],
};

type ModelRunSeq = number;
type TriggerKey = string;
type JudgeSessionKey = string;
type MailboxStatus = "none" | "pending" | "done";
type E2ePlanStatus = "draft" | "verified_ready" | "pending_approval";
type E2eRunStatus = "none" | "starting" | "running" | "finished_clean" | "finished_concern" | "failed";
type E2eTriggerOutcome = "none" | "clean" | "concern" | "failed";
type E2eWorkRole = "none" | "planner" | "verifier";
type E2eWorkStatus = "none" | "requested" | "starting" | "running" | "done" | "failed";

type E2eActionName =
  | "boardStarts"
  | "crossPlanAttempt"
  | "dispatcherEmitTrigger"
  | "dispatcherFollowKill"
  | "dispatcherStart"
  | "hostCrash"
  | "judgeDecidesPlan"
  | "replayOutbox"
  | "routerHandleTrigger"
  | "staleTokenAttempt"
  | "terminalKilled"
  | "workerFinishClean"
  | "workerFinishConcern"
  | "workerStart";

interface ModelState {
  readonly activeRuns: number;
  readonly badTokenAccepted: boolean;
  readonly chatNotePosted: boolean;
  readonly crashes: number;
  readonly crossPlanAccepted: boolean;
  readonly duplicateTrigger: boolean;
  readonly hostPort: number;
  readonly judgeWoken: boolean;
  readonly mechanicalWokeJudge: boolean;
  readonly [MAILBOX_WIRE_KEY]: MailboxStatus;
  readonly pidAlive: boolean;
  readonly planStatus: E2ePlanStatus;
  readonly runId: ModelRunSeq;
  readonly runPort: number;
  readonly runStatus: E2eRunStatus;
  readonly stepHeld: boolean;
  readonly tokenActive: boolean;
  readonly triggerEmittedForRun: number;
  readonly triggerOutcome: E2eTriggerOutcome;
  readonly triggerPending: boolean;
  readonly up: boolean;
  readonly workCount: number;
  readonly workRole: E2eWorkRole;
  readonly workStatus: E2eWorkStatus;
}

interface TraceEntry {
  readonly action: string | null;
  readonly state: ModelState;
}

interface E2eCoverage {
  cleanFlow: number;
  concernFlow: number;
  crashRecovered: number;
  crossPlanRejected: number;
  killRecovered: number;
  staleRejected: number;
}

interface E2eSeedOutcome {
  readonly coverage: Readonly<E2eCoverage>;
  readonly trace: readonly TraceEntry[];
  readonly violations: readonly string[];
}

function asPlanId(raw: string): PlanId {
  if (!isPlanId(raw)) {
    throw new Error(`bad plan id: ${raw}`);
  }
  return raw;
}

function asCardId(raw: string): CardId {
  if (!isCardId(raw)) {
    throw new Error(`bad card id: ${raw}`);
  }
  return raw;
}

function tryCardId(raw: string): CardId | null {
  if (!isCardId(raw)) {
    return null;
  }
  return raw;
}

function asRunId(raw: string): RunId {
  if (!isRunId(raw)) {
    throw new Error(`bad run id: ${raw}`);
  }
  return raw;
}

function asSessionId(raw: string): SessionId {
  if (!isSessionId(raw)) {
    throw new Error(`bad session id: ${raw}`);
  }
  return raw;
}

function asChatEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) {
    throw new Error(`bad chat entry id: ${raw}`);
  }
  return raw;
}

const PLAN_A = asPlanId("plan-e2e-aaaa001");
const PLAN_B = asPlanId("plan-e2e-bbbb002");
const PLANNER_SESSION = asSessionId("plannersess00001");
const VERIFIER_SESSION = asSessionId("verifiersess0001");

function emptyE2eCoverage(): E2eCoverage {
  return {
    cleanFlow: ZERO,
    concernFlow: ZERO,
    crashRecovered: ZERO,
    crossPlanRejected: ZERO,
    killRecovered: ZERO,
    staleRejected: ZERO,
  };
}

function isDoneState(state: Readonly<ModelState>): boolean {
  return state.up && !state.triggerPending && (state.planStatus === "pending_approval" || state.judgeWoken);
}

export {
  BASE_MS,
  BASE_REV,
  CHAT_ID_OFFSET,
  DRAFT,
  GITHUB_OWNER_ID,
  JUDGE_TOKENS,
  MAILBOX_WIRE_KEY,
  MAX_CRASHES,
  MAX_RUNS,
  MAX_STEPS,
  ONE,
  OWNER,
  PAD_EIGHT,
  PAD_FOUR,
  PLANNER_SESSION,
  PLAN_A,
  PLAN_B,
  POLICY_VERSION,
  PORT_BASE,
  REV_ONE,
  STEP_MS,
  VERIFIER_SESSION,
  ZERO,
  asCardId,
  asChatEntryId,
  asPlanId,
  asRunId,
  asSessionId,
  emptyE2eCoverage,
  isDoneState,
  tryCardId,
};
export type { CardId } from "../../modules/cards/index.ts";
export type { ChatEntryId } from "../../modules/chat/index.ts";
export type { RunId } from "../../modules/plans/index.ts";
export type { SessionId } from "../../modules/identities/index.ts";
export type {
  E2eActionName,
  E2eCoverage,
  E2ePlanStatus,
  E2eRunStatus,
  E2eSeedOutcome,
  E2eTriggerOutcome,
  E2eWorkRole,
  E2eWorkStatus,
  JudgeSessionKey,
  MailboxStatus,
  ModelState,
  TraceEntry,
  TriggerKey,
};
