import {
  AGENT,
  AT,
  ONE,
  OWNER,
  ROUTER,
  TWO,
  WRITER,
  ZERO,
  doneState,
  makePlan,
  makeState,
  sessionId,
} from "./move-fixtures.ts";
import type { Actor, PlanLifecycle, PlanQuestion } from "../index.ts";
import { addQuestion, answerQuestion, applyPlanAction, hasOpenQuestion, incorporateQuestions } from "../index.ts";
import { expect, it, vi } from "vitest";
import { userIdFromGithub } from "../../identities/index.ts";

vi.setConfig({ testTimeout: 5000 });

const MEMBER = userIdFromGithub(TWO);
const JUDGE_SESSION = sessionId("judgesession0001");
const JUDGE: Actor = { kind: "judge", sessionId: JUDGE_SESSION };
const JUDGE_FOR_MEMBER: Actor = { kind: "judge", onBehalfOf: MEMBER, sessionId: JUDGE_SESSION };
const UNKNOWN_QUESTION = 99;

function emptyDraft(): PlanLifecycle {
  return makeState(makePlan({ body: "Body", steps: [] }));
}

function stateWithQuestion(assumption: string | null = null): PlanLifecycle {
  return doneState(
    addQuestion(
      emptyDraft(),
      { assumption, kind: "question", options: ["a", "b"], recommended: "a", text: "Which?" },
      { at: AT, by: JUDGE },
    ),
  );
}

function firstQuestion(questions: readonly PlanQuestion[]): PlanQuestion {
  const first = questions[ZERO];
  if (!first) {
    throw new Error("expected a question");
  }
  return first;
}

it("adds a question and counts an assumption as answered by the asker", () => {
  expect.hasAssertions();
  const open = stateWithQuestion();
  expect(open.questions[ZERO]).toMatchObject({ answer: null, number: ONE, recommended: "a" });
  expect(hasOpenQuestion(open)).toBe(true);
  const assumed = stateWithQuestion("a");
  expect(assumed.questions[ZERO]).toMatchObject({ answer: "a", answeredBy: JUDGE_SESSION });
  expect(hasOpenQuestion(assumed)).toBe(false);
});

it("accepts owner answers and judge answers for a named member", () => {
  expect.hasAssertions();
  const byOwner = answerQuestion(
    stateWithQuestion(),
    { answer: "b", kind: "answer", number: ONE },
    { at: AT, by: OWNER },
  );
  expect(byOwner.kind).toBe("done");
  expect(doneState(byOwner).questions[ZERO]).toMatchObject({ answer: "b", answeredBy: "github:1" });
  const byJudge = answerQuestion(
    stateWithQuestion(),
    { answer: "a", kind: "answer", number: ONE },
    { at: AT, by: JUDGE_FOR_MEMBER },
  );
  expect(firstQuestion(doneState(byJudge).questions).answeredBy).toBe("github:2");
});

it.each([
  { by: ROUTER, role: "router" },
  { by: AGENT, role: "agent" },
  { by: JUDGE, role: "unnamed judge" },
])("refuses an answer from the $role", ({ by }: { readonly by: Actor }) => {
  expect.hasAssertions();
  expect(answerQuestion(stateWithQuestion(), { answer: "a", kind: "answer", number: ONE }, { at: AT, by }).kind).toBe(
    "refused",
  );
});

it("refuses answering twice and answering an unknown question", () => {
  expect.hasAssertions();
  const state = stateWithQuestion();
  const answered = doneState(
    answerQuestion(state, { answer: "a", kind: "answer", number: ONE }, { at: AT, by: OWNER }),
  );
  expect(answerQuestion(answered, { answer: "b", kind: "answer", number: ONE }, { at: AT, by: OWNER }).kind).toBe(
    "refused",
  );
  expect(
    answerQuestion(state, { answer: "a", kind: "answer", number: UNKNOWN_QUESTION }, { at: AT, by: OWNER }).kind,
  ).toBe("refused");
});

it("incorporates by save and replacing an assumption clears incorporation", () => {
  expect.hasAssertions();
  const assumed = stateWithQuestion("a");
  const state = { ...assumed, questions: incorporateQuestions(assumed.questions, [ONE], TWO) };
  expect(firstQuestion(state.questions).incorporatedIn).toBe(TWO);
  const replaced = doneState(
    answerQuestion(state, { answer: "b", kind: "answer", number: ONE }, { at: AT, by: OWNER }),
  );
  expect(replaced.questions[ZERO]).toMatchObject({ answer: "b", answeredBy: "github:1", incorporatedIn: null });
  const unanswered = stateWithQuestion();
  expect(firstQuestion(incorporateQuestions(unanswered.questions, [ONE], TWO)).incorporatedIn).toBeNull();
});

it("refuses a validation by the session that wrote the revision", () => {
  expect.hasAssertions();
  const outcome = applyPlanAction(emptyDraft(), {
    action: { concerns: "", kind: "validate", rev: ONE, verdict: "ready" },
    at: AT,
    by: WRITER,
  });
  expect(outcome.kind).toBe("refused");
});
