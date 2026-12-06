import type { Plan, PlanId, PlanLifecycle, PlanStepDraft, StepRun } from "../index.ts";
import { isPlanId, planHash } from "../index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isSessionId } from "../../identities/index.ts";

const AT = "2026-12-05T00:00:00.000Z";

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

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

function makePlan(overrides: Partial<Plan> = {}): Plan {
  const draft = { body: "Body", steps: [step("alpha"), step("beta", ["alpha"])] };
  return {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash: planHash(draft),
    currentRev: 1,
    endedAt: null,
    handedOverRev: null,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision: draft,
    skipReason: null,
    status: "draft",
    ...overrides,
  };
}

function run(key: string, overrides: Partial<StepRun> = {}): StepRun {
  return {
    key,
    notes: null,
    prUrl: null,
    releases: 0,
    reviewSession: null,
    session: null,
    status: "pending",
    verdicts: 0,
    version: 0,
    ...overrides,
  };
}

function makeState(overrides: Partial<PlanLifecycle> = {}): PlanLifecycle {
  return {
    currentWrittenBySession: "judgesession0001",
    decisions: [],
    handedSteps: [],
    plan: makePlan(),
    questions: [],
    stepRuns: [],
    validations: [],
    ...overrides,
  };
}

function openQuestionState(): PlanLifecycle {
  return makeState({
    questions: [
      {
        answer: null,
        answeredAt: null,
        answeredBy: null,
        assumption: null,
        incorporatedIn: null,
        number: 1,
        options: ["a"],
        recommended: null,
        text: "Which?",
      },
    ],
  });
}

function handedState(runs: readonly StepRun[]): PlanLifecycle {
  const steps = [step("alpha"), step("beta", ["alpha"])];
  return makeState({
    handedSteps: steps,
    plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
    stepRuns: runs,
  });
}

export { AT, handedState, makePlan, makeState, openQuestionState, run, sessionId };
