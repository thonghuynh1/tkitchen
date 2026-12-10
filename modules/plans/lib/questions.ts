import type { Actor, AnswerRead, PlanAction, PlanLifecycle, PlanQuestion, PlanSaveInput } from "./contract.ts";

const ONE = 1;
const ZERO = 0;

type QuestionOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string };

interface Acting {
  readonly at: string;
  readonly by: Actor;
}

type QuestionAction = Extract<PlanAction, { kind: "question" }>;
type AnswerAction = Extract<PlanAction, { kind: "answer" }>;

function actorLabel(by: Actor): string {
  if (by.kind === "owner") {
    return by.id;
  }
  if (by.kind === "router") {
    return "router";
  }
  return by.sessionId;
}

function isOpenQuestion(question: PlanQuestion): boolean {
  return question.answer === null;
}

function hasOpenQuestion(state: PlanLifecycle): boolean {
  return state.questions.some((question) => isOpenQuestion(question));
}

function matchingQuestion(question: PlanQuestion, updated: PlanQuestion): PlanQuestion {
  if (question.number === updated.number) {
    return updated;
  }
  return question;
}

function replaceQuestion(state: PlanLifecycle, updated: PlanQuestion): PlanLifecycle {
  return { ...state, questions: state.questions.map((question) => matchingQuestion(question, updated)) };
}

function nextNumber(questions: readonly PlanQuestion[]): number {
  let max = ZERO;
  for (const question of questions) {
    max = Math.max(max, question.number);
  }
  return max + ONE;
}

function assumedAnswer(
  assumption: string | null,
  by: Actor,
  at: string,
): Pick<PlanQuestion, "answeredAt" | "answeredBy"> {
  if (assumption === null) {
    return { answeredAt: null, answeredBy: null };
  }
  return { answeredAt: at, answeredBy: actorLabel(by) };
}

function validQuestion(action: QuestionAction): boolean {
  return action.text.trim() !== "" && action.options.length !== ZERO;
}

function addQuestion(state: PlanLifecycle, action: QuestionAction, { at, by }: Acting): QuestionOutcome {
  if (by.kind === "router") {
    return { kind: "refused", reason: "router cannot ask a question" };
  }
  if (!validQuestion(action)) {
    return { kind: "refused", reason: "question needs text and options" };
  }
  const assumption = action.assumption ?? null;
  const question: PlanQuestion = {
    answer: assumption,
    ...assumedAnswer(assumption, by, at),
    assumption,
    incorporatedIn: null,
    number: nextNumber(state.questions),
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
  if (by.kind === "judge") {
    return by.onBehalfOf ?? null;
  }
  return null;
}

function isOwnerActing(by: Actor): boolean {
  return (
    by.kind === "owner" || (by.kind === "judge" && by.onBehalfOfOwner === true && typeof by.onBehalfOf === "string")
  );
}

function canAnswer(question: PlanQuestion, by: Actor): boolean {
  if (question.answer === null) {
    return true;
  }
  return isOwnerActing(by) && question.answer === question.assumption;
}

type Questions = readonly PlanQuestion[];
type EarlierQuestion = ReturnType<Questions["find"]>;

function isReplacement(earlier: EarlierQuestion, question: PlanQuestion): boolean {
  if (!earlier) {
    return false;
  }
  return earlier.answer !== null && earlier.answer !== question.answer;
}

function answerChanged(earlier: EarlierQuestion, question: PlanQuestion): boolean {
  if (question.answer === null) {
    return false;
  }
  return !earlier || earlier.answer !== question.answer;
}

function readAnswers(questions: Questions): AnswerRead[] {
  return questions.flatMap((question) => {
    if (question.answer === null) {
      return [];
    }
    return [{ answer: question.answer, number: question.number }];
  });
}

function isCreditable(
  question: PlanQuestion,
  answeredRev: number,
  save: Pick<PlanSaveInput, "answersRead" | "baseRev">,
): boolean {
  if (question.answer === null) {
    return false;
  }
  const read = (save.answersRead ?? []).find((item) => item.number === question.number);
  if (read) {
    return read.answer === question.answer;
  }
  return answeredRev < save.baseRev;
}

function withAnswer(
  state: PlanLifecycle,
  question: PlanQuestion,
  answer: Pick<PlanQuestion, "answer" | "answeredAt" | "answeredBy">,
): QuestionOutcome {
  const updated = { ...question, ...answer };
  if (isReplacement(question, updated)) {
    return { kind: "done", next: replaceQuestion(state, { ...updated, incorporatedIn: null }) };
  }
  return { kind: "done", next: replaceQuestion(state, updated) };
}

function answerQuestion(state: PlanLifecycle, action: AnswerAction, { at, by }: Acting): QuestionOutcome {
  const answeredBy = answererOf(by);
  if (answeredBy === null) {
    return { kind: "refused", reason: "only the owner or the judge for a member can answer" };
  }
  const question = state.questions.find((item) => item.number === action.number);
  if (!question) {
    return { kind: "refused", reason: "question not found" };
  }
  if (!canAnswer(question, by)) {
    return { kind: "refused", reason: "question is already answered" };
  }
  return withAnswer(state, question, { answer: action.answer, answeredAt: at, answeredBy });
}

function incorporateQuestion(question: PlanQuestion, numbers: readonly number[], rev: number): PlanQuestion {
  if (numbers.includes(question.number) && question.answer !== null) {
    return { ...question, incorporatedIn: rev };
  }
  return question;
}

function incorporateQuestions(
  questions: readonly PlanQuestion[],
  numbers: readonly number[],
  rev: number,
): PlanQuestion[] {
  return questions.map((question) => incorporateQuestion(question, numbers, rev));
}

export {
  actorLabel,
  addQuestion,
  answerQuestion,
  hasOpenQuestion,
  incorporateQuestions,
  isOpenQuestion,
  isOwnerActing,
  isCreditable,
  readAnswers,
  answerChanged,
};
