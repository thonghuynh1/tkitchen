import type {
  Actor,
  ApplySaveOutcome,
  Plan,
  PlanAction,
  PlanDraft,
  PlanId,
  PlanLifecycle,
  PlanStepDraft,
  StepRun,
} from "../index.ts";
import { applyPlanAction, isPlanId, planHash } from "../index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const OWNER: Actor = { id: userIdFromGithub(ONE), kind: "owner" };
const ROUTER: Actor = { kind: "router" };

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const WRITER_SESSION = sessionId("writersession001");
const WRITER: Actor = { kind: "agent", sessionId: WRITER_SESSION };
const AGENT_SESSION = sessionId("agentsession00001");
const AGENT: Actor = { kind: "agent", sessionId: AGENT_SESSION };
const OTHER_SESSION = sessionId("othersession0001");
const OTHER: Actor = { kind: "agent", sessionId: OTHER_SESSION };

interface EndedPlan {
  readonly skipReason: string | null;
  readonly status: "closed" | "skipped";
}

const ENDED_PLANS: readonly EndedPlan[] = [
  { skipReason: null, status: "closed" },
  { skipReason: "not needed", status: "skipped" },
];

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

function step(key: string, dependsOn: readonly string[] = []): PlanStepDraft {
  return { dependsOn, key, repo: null, substeps: [], title: `Step ${key}` };
}

function run(key: string, overrides: Partial<StepRun> = {}): StepRun {
  return {
    key,
    notes: null,
    prUrl: null,
    releases: ZERO,
    reviewSession: null,
    session: null,
    status: "pending",
    verdicts: ZERO,
    version: ZERO,
    ...overrides,
  };
}

function makePlan(revision: PlanDraft | null, overrides: Partial<Plan> = {}): Plan {
  let currentHash: string | null = null;
  let currentRev = ZERO;
  if (revision) {
    currentHash = planHash(revision);
    currentRev = ONE;
  }
  return {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash,
    currentRev,
    endedAt: null,
    handedOverRev: null,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision,
    skipReason: null,
    status: "draft",
    ...overrides,
  };
}

function makeState(plan: Plan, overrides: Partial<PlanLifecycle> = {}): PlanLifecycle {
  return {
    currentWrittenBySession: WRITER_SESSION,
    decisions: [],
    handedSteps: [],
    plan,
    questions: [],
    stepRuns: [],
    validations: [],
    ...overrides,
  };
}

function planState(overrides: Partial<Plan> = {}, lifecycle: Partial<PlanLifecycle> = {}): PlanLifecycle {
  return makeState(makePlan({ body: "Body", steps: [step("alpha")] }, overrides), lifecycle);
}

function movePlan(state: PlanLifecycle, action: PlanAction, by: Actor): ReturnType<typeof applyPlanAction> {
  return applyPlanAction(state, { action, at: AT, by });
}

function doneState(
  outcome: { readonly kind: "done"; readonly next: PlanLifecycle } | { readonly kind: "refused" | "stale" },
): PlanLifecycle {
  if (outcome.kind !== "done") {
    throw new Error(`expected done, got ${outcome.kind}`);
  }
  return outcome.next;
}

function createdPlan(outcome: ApplySaveOutcome): Plan {
  if (outcome.kind !== "created") {
    throw new Error(`expected created, got ${outcome.kind}`);
  }
  return outcome.next;
}

export type { EndedPlan };
export {
  AGENT,
  AGENT_SESSION,
  AT,
  ENDED_PLANS,
  OTHER,
  OTHER_SESSION,
  createdPlan,
  doneState,
  makePlan,
  makeState,
  movePlan,
  ONE,
  OWNER,
  planState,
  ROUTER,
  run,
  sessionId,
  step,
  THREE,
  TWO,
  WRITER,
  ZERO,
};
