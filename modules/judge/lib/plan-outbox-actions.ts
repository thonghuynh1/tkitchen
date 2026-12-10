import type { Actor, PlanId, PlanState } from "../../plans/index.ts";
import type { JudgeChatEntry, JudgeMove, JudgeOwner, JudgePlanMove, JudgePlans, JudgeReplies } from "./contract.ts";
import type { UserId } from "../../identities/index.ts";
import { escalatedText } from "./label-projection.ts";
import { isPlanMove } from "./moves.ts";
import { isUserId } from "../../identities/index.ts";
import { waiterReplyId } from "./reply-id.ts";

type QuestionPlanMove = Extract<JudgePlanMove, { readonly kind: "question" }>;
type AnswerPlanMove = Extract<JudgePlanMove, { readonly kind: "answer" }>;
type JudgeSessionId = Extract<Actor, { readonly kind: "judge" }>["sessionId"];

interface ReplayPlanMovesInput {
  readonly at: string;
  readonly cardKey: string;
  readonly linesBySeq?: ReadonlyMap<number, Readonly<JudgeChatEntry>>;
  readonly moves: readonly JudgeMove[];
  readonly owner?: Readonly<JudgeOwner>;
  readonly planId?: PlanId | null | undefined;
  readonly plans: JudgePlans | undefined;
  readonly replies?: Readonly<JudgeReplies>;
  readonly sessionKey: string;
}

function judgeActorWithSession(
  sessionId: JudgeSessionId,
  behalf?: { readonly onBehalfOf: UserId; readonly onBehalfOfOwner?: boolean },
): Extract<Actor, { readonly kind: "judge" }> {
  if (!behalf) {
    return { kind: "judge", sessionId };
  }
  if (behalf.onBehalfOfOwner === true) {
    return { kind: "judge", onBehalfOf: behalf.onBehalfOf, onBehalfOfOwner: true, sessionId };
  }
  return { kind: "judge", onBehalfOf: behalf.onBehalfOf, sessionId };
}

function loadBoundState(plans: JudgePlans, cardKey: string, boundPlanId: PlanId | null | undefined): PlanState | null {
  const state = plans.loadStateForCard(cardKey);
  if (state === null) {
    return null;
  }
  if (typeof boundPlanId === "string" && state.plan.id !== boundPlanId) {
    return null;
  }
  return state;
}

function lineAuthorId(line: Readonly<JudgeChatEntry> | undefined): UserId | null {
  if (!line) {
    return null;
  }
  if (typeof line.authorId === "string" && isUserId(line.authorId)) {
    return line.authorId;
  }
  return null;
}

function pingUserId(input: ReplayPlanMovesInput, seq: number | undefined): UserId | null {
  if (typeof seq !== "number" || !input.linesBySeq) {
    return null;
  }
  return lineAuthorId(input.linesBySeq.get(seq));
}

function ownerIdOf(input: ReplayPlanMovesInput): UserId | null {
  if (!input.owner) {
    return null;
  }
  return input.owner.id ?? null;
}

function ownerLoginOf(input: ReplayPlanMovesInput): string | null {
  if (!input.owner) {
    return null;
  }
  return input.owner.login();
}

function isPresentNullable(value: string | null | undefined): value is string | null {
  return value === null || typeof value === "string";
}

function buildQuestionAction(move: QuestionPlanMove): {
  readonly assumption?: string | null;
  readonly kind: "question";
  readonly options: readonly string[];
  readonly recommended?: string | null;
  readonly text: string;
} {
  const action: {
    assumption?: string | null;
    kind: "question";
    options: readonly string[];
    recommended?: string | null;
    text: string;
  } = {
    kind: "question",
    options: move.options,
    text: move.text,
  };
  if (isPresentNullable(move.recommended)) {
    action.recommended = move.recommended;
  }
  if (isPresentNullable(move.assumption)) {
    action.assumption = move.assumption;
  }
  return action;
}

function applyQuestionMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  detail: { readonly move: QuestionPlanMove; readonly sessionId: JudgeSessionId },
): void {
  const state = loadBoundState(plans, input.cardKey, input.planId);
  if (state === null || state.questions.some((question) => question.text === detail.move.text)) {
    return;
  }
  plans.act({
    action: buildQuestionAction(detail.move),
    at: input.at,
    by: judgeActorWithSession(detail.sessionId),
    planId: state.plan.id,
  });
}

function replyLineOf(input: ReplayPlanMovesInput, seq: number): Readonly<JudgeChatEntry> | null {
  if (!input.linesBySeq) {
    return null;
  }
  return input.linesBySeq.get(seq) ?? null;
}

function refusalLineInfo(line: Readonly<JudgeChatEntry> | null): {
  readonly authorLogin: string;
  readonly replyToEntry: string | null;
  readonly replyToId: string | null;
} {
  if (line === null) {
    return { authorLogin: "member", replyToEntry: null, replyToId: null };
  }
  return { authorLogin: line.authorLogin, replyToEntry: line.replyToId ?? line.entryId, replyToId: line.replyToId };
}

function postAnswerRefusal(
  input: ReplayPlanMovesInput,
  detail: { readonly index: number; readonly move: AnswerPlanMove; readonly reason: string },
): void {
  const replies = input.replies ?? null;
  if (replies === null) {
    return;
  }
  const info = refusalLineInfo(replyLineOf(input, detail.move.to));
  const text = escalatedText({
    authorLogin: info.authorLogin,
    ownerLogin: ownerLoginOf(input),
    reason: `could not record answer to question ${String(detail.move.number)}: ${detail.reason}`,
    replyToId: info.replyToId,
  });
  replies.post({
    cardId: input.cardKey,
    id: waiterReplyId(`${input.sessionKey}:answer-refused`, detail.index),
    replyToId: info.replyToEntry,
    text,
  });
}

function alreadyAnsweredBy(state: PlanState, move: AnswerPlanMove, authorId: UserId | null): boolean {
  const existing = state.questions.find((question) => question.number === move.number) ?? null;
  if (existing === null || authorId === null) {
    return false;
  }
  return existing.answer === move.answer && existing.answeredBy === authorId;
}

function reportAnswerOutcome(
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: AnswerPlanMove },
  outcome: ReturnType<JudgePlans["act"]>,
): void {
  if (outcome.kind === "refused") {
    postAnswerRefusal(input, { index: entry.index, move: entry.move, reason: outcome.reason });
  } else if (outcome.kind === "stale") {
    postAnswerRefusal(input, { index: entry.index, move: entry.move, reason: "plan changed while recording answer" });
  }
}

function applyAnswerMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: AnswerPlanMove; readonly sessionId: JudgeSessionId },
): void {
  const state = loadBoundState(plans, input.cardKey, input.planId);
  const authorId = pingUserId(input, entry.move.to);
  if (state === null || alreadyAnsweredBy(state, entry.move, authorId)) {
    return;
  }
  if (authorId === null) {
    postAnswerRefusal(input, { index: entry.index, move: entry.move, reason: "missing answering user" });
    return;
  }
  const by = judgeActorWithSession(entry.sessionId, {
    onBehalfOf: authorId,
    onBehalfOfOwner: ownerIdOf(input) === authorId,
  });
  reportAnswerOutcome(
    input,
    entry,
    plans.act({
      action: { answer: entry.move.answer, kind: "answer", number: entry.move.number },
      at: input.at,
      by,
      planId: state.plan.id,
    }),
  );
}

type WorkPlanMove = Extract<JudgePlanMove, { readonly kind: "plan" | "revise" | "replan" | "instruct" | "rework" }>;

function isStepWorkMove(move: WorkPlanMove): move is Extract<WorkPlanMove, { readonly kind: "instruct" | "rework" }> {
  return move.kind === "instruct" || move.kind === "rework";
}

function workRoleFor(move: WorkPlanMove): "planner" | "implementer" {
  if (isStepWorkMove(move)) {
    return "implementer";
  }
  return "planner";
}

function workStepKeyFor(move: WorkPlanMove): string | null {
  if (isStepWorkMove(move)) {
    return move.stepKey;
  }
  return null;
}

function workRevFor(
  move: WorkPlanMove,
  plan: { readonly currentRev: number; readonly handedOverRev: number | null },
): number {
  if (isStepWorkMove(move)) {
    return plan.handedOverRev ?? plan.currentRev;
  }
  return plan.currentRev;
}

interface IndexedPlanMove {
  readonly index: number;
  readonly move: JudgePlanMove;
}

function indexedPlanMoves(moves: readonly JudgeMove[]): readonly IndexedPlanMove[] {
  const list: IndexedPlanMove[] = [];
  for (const [index, move] of moves.entries()) {
    if (isPlanMove(move)) {
      list.push({ index, move });
    }
  }
  return list;
}

function notifyWorkQueued(plans: JudgePlans): void {
  if (typeof plans.onWorkQueued === "function") {
    plans.onWorkQueued();
  }
}

function isSessionPlan(state: PlanState | null, planId: PlanId): state is PlanState {
  if (state === null) {
    return false;
  }
  return state.plan.id === planId;
}

function loadBoundPlan(plans: JudgePlans, input: ReplayPlanMovesInput): PlanState | null {
  if (typeof input.planId !== "string" || typeof plans.loadState !== "function") {
    return null;
  }
  return plans.loadState(input.planId);
}

export {
  applyAnswerMove,
  applyQuestionMove,
  indexedPlanMoves,
  isSessionPlan,
  judgeActorWithSession,
  loadBoundPlan,
  loadBoundState,
  notifyWorkQueued,
  ownerIdOf,
  pingUserId,
  workRevFor,
  workRoleFor,
  workStepKeyFor,
};
export type { IndexedPlanMove, ReplayPlanMovesInput, WorkPlanMove };
