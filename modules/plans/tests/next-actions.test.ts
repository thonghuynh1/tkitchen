import type { Plan, PlanId, PlanLifecycle, PlanStepDraft, StepRun } from "../index.ts";
import { describe, expect, it } from "vitest";
import { isPlanId, nextActions, planHash } from "../index.ts";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";

const AT = "2026-12-05T00:00:00.000Z";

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
    currentWrittenBySession: "writersession001",
    decisions: [],
    handedSteps: [],
    plan: makePlan(),
    questions: [],
    stepRuns: [],
    validations: [{ at: AT, concerns: "", rev: 1, session: "othersession0001", verdict: "ready" }],
    ...overrides,
  };
}

function openQuestion(number: number) {
  return {
    answer: null,
    answeredAt: null,
    answeredBy: null,
    assumption: null,
    incorporatedIn: null,
    number,
    options: ["a"],
    recommended: null,
    text: "Which?",
  };
}

describe(nextActions, () => {
  it("is empty for closed and skipped", () => {
    expect(nextActions(makeState({ plan: makePlan({ status: "closed" }) }))).toEqual([]);
    expect(nextActions(makeState({ plan: makePlan({ skipReason: "x", status: "skipped" }) }))).toEqual([]);
  });

  it("lists each open question for a person and hides the planning action", () => {
    const state = makeState({ questions: [openQuestion(1), openQuestion(2)] });
    expect(nextActions(state)).toEqual([
      { kind: "answer_question", question: 1, takenBy: "person" },
      { kind: "answer_question", question: 2, takenBy: "person" },
    ]);
  });

  it("lists approve for pending_approval", () => {
    expect(nextActions(makeState({ plan: makePlan({ status: "pending_approval" }) }))).toEqual([
      { kind: "approve", takenBy: "person" },
    ]);
  });

  const draftCases: { name: string; state: PlanLifecycle; expected: object[] }[] = [
    {
      expected: [{ kind: "decide_escalation", takenBy: "person" }],
      name: "decide_escalation first",
      state: makeState({
        plan: makePlan({ currentRev: 3 }),
        validations: [1, 2, 3].map((rev) => ({
          at: AT,
          concerns: "no",
          rev,
          session: "othersession0001",
          verdict: "not_ready" as const,
        })),
      }),
    },
    {
      expected: [{ kind: "plan", takenBy: "judge" }],
      name: "plan with no revision",
      state: makeState({
        plan: makePlan({ currentHash: null, currentRev: 0, revision: null }),
        validations: [],
      }),
    },
    {
      expected: [{ kind: "revise", takenBy: "judge" }],
      name: "revise after reject",
      state: makeState({
        decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: 1, seq: 1 }],
      }),
    },
    {
      expected: [{ kind: "revise", takenBy: "judge" }],
      name: "revise after unincorporated answer",
      state: makeState({
        questions: [
          {
            answer: "a",
            answeredAt: AT,
            answeredBy: "github:1",
            assumption: null,
            incorporatedIn: null,
            number: 1,
            options: ["a"],
            recommended: null,
            text: "Which?",
          },
        ],
      }),
    },
    {
      expected: [{ kind: "verify", takenBy: "router" }],
      name: "verify when not validated",
      state: makeState({ validations: [] }),
    },
    {
      expected: [{ kind: "revise", takenBy: "judge" }],
      name: "revise when not_ready",
      state: makeState({
        validations: [{ at: AT, concerns: "no", rev: 1, session: "othersession0001", verdict: "not_ready" }],
      }),
    },
    {
      expected: [{ kind: "submit", takenBy: "router" }],
      name: "submit when ready",
      state: makeState(),
    },
    {
      expected: [{ kind: "submit", takenBy: "router" }],
      name: "submit when not_ready but forced",
      state: makeState({
        decisions: [{ at: AT, by: "github:1", kind: "force_submit", reason: null, rev: 1, seq: 1 }],
        validations: [{ at: AT, concerns: "no", rev: 1, session: "othersession0001", verdict: "not_ready" }],
      }),
    },
  ];
  for (const row of draftCases) {
    it(`draft: ${row.name}`, () => {
      expect(nextActions(row.state)).toEqual(row.expected);
    });
  }

  it("lists hand_over for approved not handed over", () => {
    const state = makeState({ plan: makePlan({ approvedRev: 1, status: "approved" }) });
    expect(nextActions(state)).toEqual([{ kind: "hand_over", takenBy: "person" }]);
  });

  it("lists handed step actions in plan order and omits unsettled and dropped steps", () => {
    const draft = { body: "Body", steps: [step("alpha"), step("beta", ["alpha"])] };
    const state = makeState({
      handedSteps: draft.steps,
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        run("alpha", { status: "done" }),
        run("beta", { status: "pending" }),
        run("dropped", { status: "ready_for_review" }),
      ],
    });
    expect(nextActions(state)).toEqual([{ kind: "implement", stepKey: "beta", takenBy: "router" }]);
  });

  it("lists review, rework, merge and step_failed per step status", () => {
    const steps = [step("a"), step("b"), step("c"), step("d")];
    const state = makeState({
      handedSteps: steps,
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [
        run("a", { status: "ready_for_review" }),
        run("b", { status: "changes_requested" }),
        run("c", { status: "awaiting_merge" }),
        run("d", { status: "failed" }),
      ],
    });
    expect(nextActions(state)).toEqual([
      { kind: "review", stepKey: "a", takenBy: "router" },
      { kind: "rework", stepKey: "b", takenBy: "judge" },
      { kind: "merge", stepKey: "c", takenBy: "person" },
      { kind: "step_failed", stepKey: "d", takenBy: "person" },
    ]);
  });

  it("lists close when every handed step is done, including zero steps", () => {
    const state = makeState({
      handedSteps: [step("alpha")],
      plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }),
      stepRuns: [run("alpha", { status: "done" })],
    });
    expect(nextActions(state)).toEqual([{ kind: "close", takenBy: "router" }]);
    const empty = makeState({ plan: makePlan({ approvedRev: 1, handedOverRev: 1, status: "approved" }) });
    expect(nextActions(empty)).toEqual([{ kind: "close", takenBy: "router" }]);
  });
});
