import type { Actor, PlanAction, PlanLifecycle, PlanQuestion } from "./contract.ts";

const ONE = 1;
const ZERO = 0;

export type QuestionOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string };

type QuestionAction = Extract<PlanAction, { kind: "question" }>;
type AnswerAction = Extract<PlanAction, { kind: "answer" }>;

export function actorLabel(by: Actor): string {
  if (by.kind === "owner") {
    return by.id;
  }
  if (by.kind === "router") {
    return "router";
  }
  return by.sessionId;
}

export function isOpenQuestion(question: PlanQuestion): boolean {
  return question.answer === null;
}

export function hasOpenQuestion(state: PlanLifecycle): boolean {
  return state.questions.some((question) => isOpenQuestion(question));
}

function replaceQuestion(state: PlanLifecycle, updated: PlanQuestion): PlanLifecycle {
  return {
    ...state,
    questions: state.questions.map((question) => (question.number === updated.number ? updated : question)),
  };
}

export function addQuestion(state: PlanLifecycle, action: QuestionAction, by: Actor, at: string): QuestionOutcome {
  if (by.kind === "router") {
    return { kind: "refused", reason: "router cannot ask a question" };
  }
  if (action.text.trim() === "" || action.options.length === ZERO) {
    return { kind: "refused", reason: "question needs text and options" };
  }
  const assumption = action.assumption ?? null;
  const number = state.questions.reduce((max, question) => Math.max(max, question.number), ZERO) + ONE;
  const question: PlanQuestion = {
    answer: assumption,
    answeredAt: assumption === null ? null : at,
    answeredBy: assumption === null ? null : actorLabel(by),
    assumption,
    incorporatedIn: null,
    number,
    options: [...action.options],
    recommended: action.recommended ?? null,
    text: action.text,
  };
  return { kind: "done", next: { ...state, questions: [...state.questions, question] } };
}

function answererOf(by: Actor): string | null {
  if (by.kind === "owner") {
    return by.id;
  }
  if (by.kind === "judge" && by.onBehalfOf !== undefined) {
    return by.onBehalfOf;
  }
  return null;
}

export function answerQuestion(state: PlanLifecycle, action: AnswerAction, by: Actor, at: string): QuestionOutcome {
  const answeredBy = answererOf(by);
  if (answeredBy === null) {
    return { kind: "refused", reason: "only the owner or the judge for a member can answer" };
  }
  const question = state.questions.find((item) => item.number === action.number);
  if (question === undefined) {
    return { kind: "refused", reason: "question not found" };
  }
  if (question.answer !== null) {
    const untouchedAssumption = question.assumption !== null && question.answer === question.assumption;
    if (by.kind !== "owner" || !untouchedAssumption) {
      return { kind: "refused", reason: "question is already answered" };
    }
    const replaced = action.answer !== question.assumption;
    return {
      kind: "done",
      next: replaceQuestion(state, {
        ...question,
        answer: action.answer,
        answeredAt: at,
        answeredBy,
        incorporatedIn: replaced ? null : question.incorporatedIn,
      }),
    };
  }
  return {
    kind: "done",
    next: replaceQuestion(state, { ...question, answer: action.answer, answeredAt: at, answeredBy }),
  };
}

export function incorporateQuestions(
  questions: readonly PlanQuestion[],
  numbers: readonly number[],
  rev: number,
): PlanQuestion[] {
  return questions.map((question) =>
    numbers.includes(question.number) && question.answer !== null ? { ...question, incorporatedIn: rev } : question,
  );
}
