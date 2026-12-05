import type { Actor, Plan, PlanId, PlanLifecycle } from "../index.ts";
import {
  addQuestion,
  answerQuestion,
  applyPlanAction,
  hasOpenQuestion,
  incorporateQuestions,
  isPlanId,
  planHash,
} from "../index.ts";
import { describe, expect, it } from "vitest";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { SessionId, UserId } from "../../identities/index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const OWNER: Actor = { id: userIdFromGithub(1), kind: "owner" };
const MEMBER: UserId = userIdFromGithub(2);
const ROUTER: Actor = { kind: "router" };

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const JUDGE: Actor = { kind: "judge", sessionId: sessionId("judgesession0001") };
const JUDGE_FOR_MEMBER: Actor = { kind: "judge", onBehalfOf: MEMBER, sessionId: sessionId("judgesession0001") };
const AGENT: Actor = { kind: "agent", sessionId: sessionId("agentsession00001") };
const WRITER: Actor = { kind: "agent", sessionId: sessionId("writersession001") };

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

function makeState(): PlanLifecycle {
  const draft = { body: "Body", steps: [] as never[] };
  const plan: Plan = {
    approvedRev: null,
    cardId: cardId("card-0001"),
    currentHash: planHash({ body: "Body", steps: [] }),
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
  };
  return {
    currentWrittenBySession: "writersession001",
    decisions: [],
    handedSteps: [],
    plan,
    questions: [],
    stepRuns: [],
    validations: [],
  };
}

function added(state: PlanLifecycle, by: Actor = JUDGE, assumption?: string): PlanLifecycle {
  const outcome = addQuestion(
    state,
    { assumption: assumption ?? null, kind: "question", options: ["a", "b"], recommended: "a", text: "Which?" },
    by,
    AT,
  );
  if (outcome.kind !== "done") {
    throw new Error("expected question added");
  }
  return outcome.next;
}

describe("questions", () => {
  it("adds a question and counts an assumption as answered by the asker", () => {
    const open = added(makeState());
    expect(open.questions[0]).toMatchObject({ answer: null, number: 1, recommended: "a" });
    expect(hasOpenQuestion(open)).toBe(true);
    const assumed = added(makeState(), JUDGE, "a");
    expect(assumed.questions[0]).toMatchObject({ answer: "a", answeredBy: "judgesession0001" });
    expect(hasOpenQuestion(assumed)).toBe(false);
  });

  it("accepts owner answers and judge answers for a named member", () => {
    const byOwner = answerQuestion(added(makeState()), { answer: "b", kind: "answer", number: 1 }, OWNER, AT);
    expect(byOwner.kind).toBe("done");
    if (byOwner.kind !== "done") {
      throw new Error("expected answer");
    }
    expect(byOwner.next.questions[0]).toMatchObject({ answer: "b", answeredBy: "github:1" });
    const byJudge = answerQuestion(
      added(makeState()),
      { answer: "a", kind: "answer", number: 1 },
      JUDGE_FOR_MEMBER,
      AT,
    );
    if (byJudge.kind !== "done") {
      throw new Error("expected answer");
    }
    expect(byJudge.next.questions[0]?.answeredBy).toBe("github:2");
  });

  it("refuses router, agent and unnamed judge answers and answering twice", () => {
    const state = added(makeState());
    for (const by of [ROUTER, AGENT, JUDGE]) {
      expect(answerQuestion(state, { answer: "a", kind: "answer", number: 1 }, by, AT).kind).toBe("refused");
    }
    const answered = answerQuestion(state, { answer: "a", kind: "answer", number: 1 }, OWNER, AT);
    if (answered.kind !== "done") {
      throw new Error("expected answer");
    }
    expect(answerQuestion(answered.next, { answer: "b", kind: "answer", number: 1 }, OWNER, AT).kind).toBe("refused");
    expect(answerQuestion(state, { answer: "a", kind: "answer", number: 99 }, OWNER, AT).kind).toBe("refused");
  });

  it("incorporates by save and replacing an assumption clears incorporation", () => {
    let state = added(makeState(), JUDGE, "a");
    state = { ...state, questions: incorporateQuestions(state.questions, [1], 2) };
    expect(state.questions[0]?.incorporatedIn).toBe(2);
    const replaced = answerQuestion(state, { answer: "b", kind: "answer", number: 1 }, OWNER, AT);
    if (replaced.kind !== "done") {
      throw new Error("expected replacement");
    }
    expect(replaced.next.questions[0]).toMatchObject({ answer: "b", answeredBy: "github:1", incorporatedIn: null });
    const unanswered = added(makeState());
    expect(incorporateQuestions(unanswered.questions, [1], 2)[0]?.incorporatedIn).toBeNull();
  });

  it("refuses a validation by the session that wrote the revision", () => {
    const outcome = applyPlanAction(makeState(), {
      action: { concerns: "", kind: "validate", verdict: "ready" },
      at: AT,
      by: WRITER,
    });
    expect(outcome.kind).toBe("refused");
  });
});
