import type { AnswerRead, FindingAnswer, PlanDraft, PlanView, SaveOutcome } from "../../../plans/index.ts";
import type { Body, TkContext, TkReply } from "./tk-context.ts";
import {
  actReply,
  asAgent,
  asJudgeFor,
  badRequest,
  conflict,
  forbidden,
  readReply,
  unprocessable,
  writeReply,
} from "./tk-context.ts";
import {
  intField,
  listField,
  nonEmptyText,
  parseAnswersRead,
  parseDraft,
  parseFindingAnswers,
  parseNumbers,
  textField,
} from "./tk-body.ts";
import type { UserId } from "../../../identities/index.ts";
import { isUserId } from "../../../identities/index.ts";
import { viewOf } from "./tk-view.ts";

interface SaveParts {
  readonly answers: readonly FindingAnswer[];
  readonly answersRead: readonly AnswerRead[];
  readonly baseRev: number;
  readonly draft: PlanDraft;
  readonly incorporates: readonly number[];
}

function noteRows(view: PlanView): readonly { readonly key: string; readonly notes: string }[] {
  return view.steps.flatMap((step) => {
    if (step.run.notes === null) {
      return [];
    }
    return [{ key: step.def.key, notes: step.run.notes }];
  });
}

function loadPlan(ctx: TkContext): TkReply {
  const view = viewOf(ctx);
  if (view === null) {
    return conflict("plan is not open");
  }
  return readReply({
    actions: view.actions,
    notes: noteRows(view),
    plan: view.plan,
    questions: view.questions,
    steps: view.steps,
    validation: view.validation,
  });
}

function listOrEmpty<Item>(
  body: Body,
  key: string,
  parse: (value: unknown) => readonly Item[] | null,
): readonly Item[] | null {
  if (!(key in body)) {
    return [];
  }
  return parse(body[key]);
}

function parseLists(body: Body): Pick<SaveParts, "answers" | "answersRead" | "incorporates"> | null {
  const answers = listOrEmpty(body, "answers", parseFindingAnswers);
  const incorporates = listOrEmpty(body, "incorporates", parseNumbers);
  const answersRead = listOrEmpty(body, "answersRead", parseAnswersRead);
  if (answers === null || incorporates === null || answersRead === null) {
    return null;
  }
  return { answers, answersRead, incorporates };
}

function parseSave(body: Body): SaveParts | string {
  const baseRev = intField(body, "baseRev");
  const draft = parseDraft(body["draft"]);
  const lists = parseLists(body);
  if (baseRev === null || draft === null || lists === null) {
    return "save needs an integer baseRev, a draft with steps, and well-formed incorporates, answersRead and answers";
  }
  return { ...lists, baseRev, draft };
}

function saveReply(outcome: SaveOutcome): TkReply {
  if (outcome.kind === "refused") {
    return conflict(outcome.reason);
  }
  if (outcome.kind === "conflict") {
    return conflict("conflict", { currentRev: outcome.currentRev });
  }
  if (outcome.kind === "invalid") {
    return unprocessable(outcome.errors);
  }
  if (outcome.kind === "created") {
    return writeReply({ kind: outcome.kind, rev: outcome.rev });
  }
  return readReply({ kind: outcome.kind, rev: outcome.rev });
}

function savePlan(ctx: TkContext): TkReply {
  const parts = parseSave(ctx.body);
  if (typeof parts === "string") {
    return badRequest(parts);
  }
  return asAgent(ctx, (by) => saveReply(ctx.store.save({ ...parts, at: ctx.at, by, planId: ctx.planId })));
}

function addQuestion(ctx: TkContext): TkReply {
  const text = nonEmptyText(ctx.body, "text");
  const options = listField(ctx.body, "options");
  if (text === null || options === null) {
    return badRequest("question needs text and an options list");
  }
  const recommended = textField(ctx.body, "recommended");
  const assumption = textField(ctx.body, "assumption");
  return asAgent(ctx, (by) =>
    actReply(
      ctx.store.act({
        action: { assumption, kind: "question", options, recommended, text },
        at: ctx.at,
        by,
        planId: ctx.planId,
      }),
    ),
  );
}

function memberOf(body: Body): UserId | null {
  const member = nonEmptyText(body, "onBehalfOf");
  if (member === null || !isUserId(member)) {
    return null;
  }
  return member;
}

function answerQuestion(ctx: TkContext): TkReply {
  const number = intField(ctx.body, "number");
  const answer = nonEmptyText(ctx.body, "answer");
  const member = memberOf(ctx.body);
  if (number === null || answer === null || member === null) {
    return badRequest("answer needs a question number, an answer and the member it is on behalf of (onBehalfOf)");
  }
  const claim = { answer, member, number, planId: ctx.planId, run: ctx.run };
  if (!ctx.hasMemberAnswer(claim)) {
    return forbidden("no recorded answer from that member backs this run");
  }
  return asJudgeFor(ctx, member, (by) =>
    actReply(ctx.store.act({ action: { answer, kind: "answer", number }, at: ctx.at, by, planId: ctx.planId })),
  );
}

export { addQuestion, answerQuestion, loadPlan, savePlan };
