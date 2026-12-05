import type { Plan, PlanId, PlanLifecycle, PlanStepDraft, StepRun } from "../index.ts";
import { checkMoves, isLegal, isPlanId, planHash } from "../index.ts";
import { describe, expect, it } from "vitest";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";

const AT = "2026-12-05T00:00:00.000Z";

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const JUDGE = { kind: "judge" as const, onBehalfOf: userIdFromGithub(1), sessionId: sessionId("judgesession0001") };
const ROUTER = { kind: "router" as const };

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

function step(key: string, dependsOn: string[] = []): PlanStepDraft {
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

function handedState(runs: StepRun[]): PlanLifecycle {
  const steps = [step("alpha"), step("beta", ["alpha"])];
  return makeState({
    handedSteps: steps,
    plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
    stepRuns: runs,
  });
}

describe("checkMoves judge moves", () => {
  it("plan is legal with no revision and illegal with one", () => {
    const empty = makeState({ plan: makePlan({ currentHash: null, currentRev: 0, revision: null }) });
    expect(checkMoves(empty, [{ kind: "plan" }], "judge")).toEqual({ ok: true });
    expect(checkMoves(makeState(), [{ kind: "plan" }], "judge").ok).toBe(false);
    expect(isLegal(empty, { kind: "plan" }, JUDGE).ok).toBe(true);
    expect(isLegal(makeState(), { kind: "plan" }, ROUTER).ok).toBe(false);
  });

  it("revise is legal after a reject and illegal when ready", () => {
    const rejected = makeState({
      decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: 1, seq: 1 }],
    });
    expect(checkMoves(rejected, [{ kind: "revise" }], "judge")).toEqual({ ok: true });
    expect(checkMoves(makeState(), [{ kind: "revise" }], "judge").ok).toBe(false);
  });

  it("replan is legal live and illegal when closed", () => {
    expect(checkMoves(makeState(), [{ kind: "replan" }], "judge")).toEqual({ ok: true });
    const asked = openQuestionState();
    const handed = handedState([run("alpha")]);
    const answerOld = checkMoves(asked, [{ kind: "replan" }, { kind: "answer", question: 1 }], "judge");
    const answerAny = checkMoves(asked, [{ kind: "replan" }, { kind: "answer" }], "judge");
    const reviseNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "revise" }], "judge");
    const planNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "plan" }], "judge");
    const instructOld = checkMoves(handed, [{ kind: "replan" }, { kind: "instruct", stepKey: "alpha" }], "judge");
    expect([answerOld.ok, answerAny.ok, reviseNew.ok, planNew.ok, instructOld.ok]).toStrictEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
    expect(checkMoves(makeState({ plan: makePlan({ status: "closed" }) }), [{ kind: "replan" }], "judge").ok).toBe(
      false,
    );
  });

  it("instruct is legal on a step not done and illegal on done", () => {
    expect(checkMoves(handedState([run("alpha")]), [{ kind: "instruct", stepKey: "alpha" }], "judge")).toEqual({
      ok: true,
    });
    expect(
      checkMoves(handedState([run("alpha", { status: "done" })]), [{ kind: "instruct", stepKey: "alpha" }], "judge").ok,
    ).toBe(false);
  });

  it("rework is legal on changes_requested and illegal on pending", () => {
    expect(
      checkMoves(
        handedState([run("alpha", { status: "changes_requested" })]),
        [{ kind: "rework", stepKey: "alpha" }],
        "judge",
      ),
    ).toEqual({ ok: true });
    expect(checkMoves(handedState([run("alpha")]), [{ kind: "rework", stepKey: "alpha" }], "judge").ok).toBe(false);
  });

  it("question and answer are legal in sequence and illegal without a question", () => {
    expect(checkMoves(makeState(), [{ kind: "question" }, { kind: "answer" }], "judge")).toEqual({ ok: true });
    expect(checkMoves(makeState(), [{ kind: "answer" }], "judge").ok).toBe(false);
  });

  it("answer then revise passes in one list", () => {
    expect(checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "revise" }], "judge")).toEqual({
      ok: true,
    });
  });
});

describe("checkMoves router moves", () => {
  it("verify then submit passes, verify alone illegal when validated", () => {
    expect(checkMoves(makeState(), [{ kind: "verify" }, { kind: "submit" }], "router")).toEqual({ ok: true });
    const validated = makeState({
      validations: [{ at: AT, concerns: "", rev: 1, session: "othersession0001", verdict: "ready" }],
    });
    expect(checkMoves(validated, [{ kind: "verify" }], "router").ok).toBe(false);
    expect(checkMoves(validated, [{ kind: "submit" }], "router")).toEqual({ ok: true });
    const unvalidated = checkMoves(makeState(), [{ kind: "submit" }], "router");
    expect(unvalidated.ok).toBe(false);
  });

  it("implement is legal on a settled pending step and illegal unsettled", () => {
    const settled = handedState([run("alpha"), run("beta")]);
    expect(checkMoves(settled, [{ kind: "implement", stepKey: "alpha" }], "router")).toEqual({ ok: true });
    expect(checkMoves(settled, [{ kind: "implement", stepKey: "beta" }], "router").ok).toBe(false);
  });

  it("review, merged and close follow step and plan status", () => {
    expect(
      checkMoves(
        handedState([run("alpha", { status: "ready_for_review" })]),
        [{ kind: "review", stepKey: "alpha" }],
        "router",
      ),
    ).toEqual({ ok: true });
    expect(checkMoves(handedState([run("alpha")]), [{ kind: "review", stepKey: "alpha" }], "router").ok).toBe(false);
    expect(
      checkMoves(
        handedState([run("alpha", { status: "awaiting_merge" })]),
        [{ kind: "merged", stepKey: "alpha" }],
        "router",
      ),
    ).toEqual({ ok: true });
    expect(checkMoves(handedState([run("alpha")]), [{ kind: "merged", stepKey: "alpha" }], "router").ok).toBe(false);
    expect(
      checkMoves(
        handedState([run("alpha", { status: "done" }), run("beta", { status: "done" })]),
        [{ kind: "close" }],
        "router",
      ),
    ).toEqual({ ok: true });
    expect(checkMoves(handedState([run("alpha")]), [{ kind: "close" }], "router").ok).toBe(false);
  });
});

describe("checkMoves taker and atomicity", () => {
  it("refuses a router move sent by the judge and a judge move sent by the router", () => {
    expect(checkMoves(makeState(), [{ kind: "submit" }], "judge").ok).toBe(false);
    expect(checkMoves(makeState(), [{ kind: "revise" }], "router").ok).toBe(false);
    expect(checkMoves(makeState(), [{ kind: "verify" }], "judge").ok).toBe(false);
    expect(checkMoves(makeState(), [{ kind: "question" }], "router").ok).toBe(false);
  });

  it("one illegal move refuses the whole list", () => {
    const outcome = checkMoves(makeState(), [{ kind: "verify" }, { kind: "close" }], "router");
    expect(outcome.ok).toBe(false);
    expect(checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "plan" }], "judge").ok).toBe(
      false,
    );
  });
});
