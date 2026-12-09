import type { Actor, PlanId, WorkId } from "../../plans/index.ts";
import type { JudgeMove, JudgePlanMove, JudgePlans } from "./contract.ts";
import { isPlanMove } from "./moves.ts";
import { isSessionId } from "../../identities/index.ts";
import { isWorkId } from "../../plans/index.ts";

const HASH_START = 0;
const EMPTY_COUNT = 0;
const WORK_ID_LENGTH = 32;
const SESSION_PAD_LENGTH = 16;

const cryptoBuiltin = process.getBuiltinModule("node:crypto");

type WorkPlanMove = Extract<JudgePlanMove, { readonly kind: "plan" | "revise" | "replan" | "instruct" | "rework" }>;
type QuestionPlanMove = Extract<JudgePlanMove, { readonly kind: "question" }>;
type AnswerPlanMove = Extract<JudgePlanMove, { readonly kind: "answer" }>;

function sha256Hex(value: string, length: number): string {
  return cryptoBuiltin.createHash("sha256").update(value, "utf8").digest("hex").slice(HASH_START, length);
}

function judgeWorkId(sessionKey: string, moveIndex: number): WorkId {
  const workId = sha256Hex(`judge-work\0${sessionKey}\0${String(moveIndex)}`, WORK_ID_LENGTH);
  if (!isWorkId(workId)) {
    throw new Error("generated judge work id is invalid");
  }
  return workId;
}

function judgeActorFor(sessionKey: string): Extract<Actor, { readonly kind: "judge" }> {
  let normalized = sessionKey;
  if (!isSessionId(normalized)) {
    normalized = sha256Hex(`judge-session\0${sessionKey}`, SESSION_PAD_LENGTH);
  }
  if (!isSessionId(normalized)) {
    throw new Error("generated judge session id is invalid");
  }
  return { kind: "judge", sessionId: normalized };
}

function isStepWorkMove(move: WorkPlanMove): move is Extract<WorkPlanMove, { readonly kind: "instruct" | "rework" }> {
  return move.kind === "instruct" || move.kind === "rework";
}

function workRoleAndStep(move: WorkPlanMove): {
  readonly role: "implementer" | "planner";
  readonly stepKey: string | null;
} {
  if (isStepWorkMove(move)) {
    return { role: "implementer", stepKey: move.stepKey };
  }
  return { role: "planner", stepKey: null };
}

interface ApplyWorkInput {
  readonly at: string;
  readonly index: number;
  readonly move: WorkPlanMove;
  readonly planId: PlanId;
  readonly rev: number;
  readonly sessionKey: string;
}

function applyWorkMove(plans: JudgePlans, input: ApplyWorkInput): boolean {
  const { role, stepKey } = workRoleAndStep(input.move);
  const outcome = plans.enqueueWork({
    at: input.at,
    brief: input.move.brief ?? null,
    executor: null,
    id: judgeWorkId(input.sessionKey, input.index),
    planId: input.planId,
    requestedBy: input.sessionKey,
    resumeFrom: null,
    rev: input.rev,
    role,
    stepKey,
  });
  return outcome.kind === "queued" || outcome.kind === "existing";
}

interface ApplyQuestionInput {
  readonly at: string;
  readonly cardKey: string;
  readonly move: QuestionPlanMove;
  readonly plans: JudgePlans;
  readonly sessionKey: string;
}

function isPresentNullable(value: string | null | undefined): value is string | null {
  return value === null || typeof value === "string";
}

function buildQuestionAction(move: QuestionPlanMove): {
  assumption?: string | null;
  kind: "question";
  options: string[];
  recommended?: string | null;
  text: string;
} {
  const action: {
    assumption?: string | null;
    kind: "question";
    options: string[];
    recommended?: string | null;
    text: string;
  } = { kind: "question", options: [...move.options], text: move.text };
  if (isPresentNullable(move.assumption)) {
    action.assumption = move.assumption;
  }
  if (isPresentNullable(move.recommended)) {
    action.recommended = move.recommended;
  }
  return action;
}

function applyQuestionMove(input: ApplyQuestionInput): void {
  const state = input.plans.loadStateForCard(input.cardKey);
  if (state === null || state.questions.some((question) => question.text === input.move.text)) {
    return;
  }
  input.plans.act({
    action: buildQuestionAction(input.move),
    at: input.at,
    by: judgeActorFor(input.sessionKey),
    planId: state.plan.id,
  });
}

interface ApplyAnswerInput {
  readonly at: string;
  readonly cardKey: string;
  readonly move: AnswerPlanMove;
  readonly plans: JudgePlans;
  readonly sessionKey: string;
}

function applyAnswerMove(input: ApplyAnswerInput): void {
  const state = input.plans.loadStateForCard(input.cardKey);
  if (state === null) {
    return;
  }
  const existing = state.questions.find((question) => question.number === input.move.number) ?? null;
  if (existing === null) {
    return;
  }
  if (existing.answer !== null) {
    return;
  }
  input.plans.act({
    action: { answer: input.move.answer, kind: "answer", number: input.move.number },
    at: input.at,
    by: judgeActorFor(input.sessionKey),
    planId: state.plan.id,
  });
}

interface ReplayPlanMovesInput {
  readonly at: string;
  readonly cardKey: string;
  readonly moves: readonly JudgeMove[];
  readonly plans: JudgePlans | undefined;
  readonly sessionKey: string;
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

function workRevFor(
  move: WorkPlanMove,
  plan: { readonly currentRev: number; readonly handedOverRev: number | null },
): number {
  if (isStepWorkMove(move)) {
    return plan.handedOverRev ?? plan.currentRev;
  }
  return plan.currentRev;
}

function applyWorkFromPlan(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: WorkPlanMove },
): "missing" | "queued" | "done" {
  const state = plans.loadStateForCard(input.cardKey);
  if (state === null) {
    return "missing";
  }
  const queued = applyWorkMove(plans, {
    at: input.at,
    index: entry.index,
    move: entry.move,
    planId: state.plan.id,
    rev: workRevFor(entry.move, state.plan),
    sessionKey: input.sessionKey,
  });
  if (queued) {
    return "queued";
  }
  return "done";
}

function applySinglePlanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: IndexedPlanMove,
): "missing" | "queued" | "done" {
  if (entry.move.kind === "question") {
    applyQuestionMove({ at: input.at, cardKey: input.cardKey, move: entry.move, plans, sessionKey: input.sessionKey });
    return "done";
  }
  if (entry.move.kind === "answer") {
    applyAnswerMove({ at: input.at, cardKey: input.cardKey, move: entry.move, plans, sessionKey: input.sessionKey });
    return "done";
  }
  return applyWorkFromPlan(plans, input, { index: entry.index, move: entry.move });
}

function notifyWorkQueued(plans: JudgePlans): void {
  const onWorkQueued = plans.onWorkQueued ?? null;
  if (onWorkQueued !== null) {
    onWorkQueued();
  }
}

function runPlanMovesLoop(plans: JudgePlans, input: ReplayPlanMovesInput, indexed: readonly IndexedPlanMove[]): void {
  let queuedAny = false;
  try {
    for (const entry of indexed) {
      const status = applySinglePlanMove(plans, input, entry);
      if (status === "missing") {
        return;
      }
      if (status === "queued") {
        queuedAny = true;
      }
    }
  } finally {
    if (queuedAny) {
      notifyWorkQueued(plans);
    }
  }
}

function replayPlanMoves(input: ReplayPlanMovesInput): void {
  const plans = input.plans ?? null;
  if (plans === null) {
    return;
  }
  const indexed = indexedPlanMoves(input.moves);
  if (indexed.length === EMPTY_COUNT) {
    return;
  }
  runPlanMovesLoop(plans, input, indexed);
}

export { judgeWorkId, replayPlanMoves };
