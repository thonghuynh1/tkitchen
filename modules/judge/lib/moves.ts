import type { JudgeChatMove, JudgeMove, JudgePlanMove } from "./contract.ts";
import type { PlanId, PlanState } from "../../plans/index.ts";
import { resolveContext, validatePlanAuthors } from "./move-authors.ts";
import { toPlanMove, validatePlanMoves } from "./plan-moves.ts";
import type { ValidateMovesOptions } from "./move-authors.ts";
import { isPlanId } from "../../plans/index.ts";

const EMPTY_COUNT = 0;
const MIN_TEXT_LENGTH = 1;
const MAX_MOVE_TEXT = 8000;
const TOP_LEVEL_TO = 0;

type ValidationOutcome = { readonly ok: true } | { readonly error: string; readonly ok: false };

interface CommittedMoves {
  readonly moves: JudgeMove[];
  readonly planId: PlanId | null | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function replyMove(record: Readonly<Record<string, unknown>>, to: number): JudgeChatMove | null {
  if (record["kind"] === "reply" && typeof record["text"] === "string") {
    return { kind: "reply", text: record["text"], to };
  }
  return null;
}

function escalateMove(record: Readonly<Record<string, unknown>>, to: number): JudgeChatMove | null {
  if (record["kind"] === "escalate" && typeof record["reason"] === "string") {
    return { kind: "escalate", reason: record["reason"], to };
  }
  return null;
}

function toMove(item: unknown): JudgeMove | null {
  if (!isRecord(item)) {
    return null;
  }
  const planMove = toPlanMove(item);
  if (planMove !== null) {
    return planMove;
  }
  const { to } = item;
  if (typeof to !== "number") {
    return null;
  }
  return replyMove(item, to) ?? escalateMove(item, to);
}

function collectMoves(items: readonly unknown[]): JudgeMove[] | null {
  const moves: JudgeMove[] = [];
  for (const item of items) {
    const move = toMove(item);
    if (move === null) {
      return null;
    }
    moves.push(move);
  }
  return moves;
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function isChatMove(move: JudgeMove): move is JudgeChatMove {
  return move.kind === "reply" || move.kind === "escalate";
}

function isPlanMove(move: JudgeMove): move is JudgePlanMove {
  return !isChatMove(move);
}

function parseMoveList(items: unknown): JudgeMove[] | null {
  if (!Array.isArray(items)) {
    return null;
  }
  return collectMoves(items);
}

function serializeCommittedMoves(moves: readonly JudgeMove[], planId: PlanId | null): string {
  return JSON.stringify({ moves, planId });
}

function parseStoredPlanId(parsed: Readonly<Record<string, unknown>>): PlanId | null | "invalid" {
  const raw = parsed["planId"];
  if (raw === null || !("planId" in parsed)) {
    return null;
  }
  if (typeof raw === "string" && isPlanId(raw)) {
    return raw;
  }
  return "invalid";
}

function parseCommittedRecord(parsed: Readonly<Record<string, unknown>>): CommittedMoves | null {
  const moves = parseMoveList(parsed["moves"]);
  if (moves === null) {
    return null;
  }
  const planId = parseStoredPlanId(parsed);
  if (planId === "invalid") {
    return null;
  }
  return { moves, planId };
}

function parseLegacyCommitted(parsed: readonly unknown[]): CommittedMoves | null {
  const moves = collectMoves(parsed);
  if (moves === null) {
    return null;
  }
  return { moves, planId: null };
}

function parseCommittedMoves(json: string | null): CommittedMoves | null {
  if (json === null) {
    return null;
  }
  const parsed = parseJson(json);
  if (Array.isArray(parsed)) {
    return parseLegacyCommitted(parsed);
  }
  if (!isRecord(parsed)) {
    return null;
  }
  return parseCommittedRecord(parsed);
}

function chatMoveBody(move: JudgeChatMove): string {
  if (move.kind === "reply") {
    return move.text;
  }
  return move.reason;
}

function validateChatText(move: JudgeChatMove): string | null {
  const trimmed = chatMoveBody(move).trim();
  if (trimmed.length < MIN_TEXT_LENGTH || trimmed.length > MAX_MOVE_TEXT) {
    return "move text must be 1-8000 characters";
  }
  return null;
}

function validateTopLevelChatMoves(chatMoves: readonly JudgeChatMove[]): ValidationOutcome {
  for (const move of chatMoves) {
    if (move.to !== TOP_LEVEL_TO) {
      return { error: `move targets a ping outside the session: ${String(move.to)}`, ok: false };
    }
    const textError = validateChatText(move);
    if (textError !== null) {
      return { error: textError, ok: false };
    }
  }
  return { ok: true };
}

function validatePingMove(move: JudgeChatMove, wanted: ReadonlySet<number>, seen: Set<number>): ValidationOutcome {
  if (!wanted.has(move.to)) {
    return { error: `move targets a ping outside the session: ${String(move.to)}`, ok: false };
  }
  if (seen.has(move.to)) {
    return { error: `duplicate move for ping ${String(move.to)}`, ok: false };
  }
  seen.add(move.to);
  const textError = validateChatText(move);
  if (textError !== null) {
    return { error: textError, ok: false };
  }
  return { ok: true };
}

function validatePingChatMoves(chatMoves: readonly JudgeChatMove[], pingSeqs: readonly number[]): ValidationOutcome {
  if (chatMoves.length !== pingSeqs.length) {
    return { error: "decide must carry exactly one move per ping", ok: false };
  }
  const wanted = new Set(pingSeqs);
  const seen = new Set<number>();
  for (const move of chatMoves) {
    const check = validatePingMove(move, wanted, seen);
    if (!check.ok) {
      return check;
    }
  }
  return { ok: true };
}

function validateChatMoves(chatMoves: readonly JudgeChatMove[], pingSeqs: readonly number[]): ValidationOutcome {
  if (pingSeqs.length === EMPTY_COUNT) {
    return validateTopLevelChatMoves(chatMoves);
  }
  return validatePingChatMoves(chatMoves, pingSeqs);
}

function validatePlanSide(
  planMoves: readonly JudgePlanMove[],
  pingSeqs: readonly number[],
  planOrOptions: PlanState | ValidateMovesOptions | null,
): ValidationOutcome {
  const context = resolveContext(planOrOptions);
  const authorValid = validatePlanAuthors(planMoves, pingSeqs, context);
  if (!authorValid.ok) {
    return authorValid;
  }
  return validatePlanMoves(planMoves, context.planState);
}

function validateMoves(
  moves: readonly JudgeMove[],
  pingSeqs: readonly number[],
  planOrOptions: PlanState | ValidateMovesOptions | null = null,
): ValidationOutcome {
  if (pingSeqs.length === EMPTY_COUNT && moves.length === EMPTY_COUNT) {
    return { error: "decide must carry at least one move", ok: false };
  }
  const chatValid = validateChatMoves(
    moves.filter((move) => isChatMove(move)),
    pingSeqs,
  );
  if (!chatValid.ok) {
    return chatValid;
  }
  return validatePlanSide(
    moves.filter((move) => isPlanMove(move)),
    pingSeqs,
    planOrOptions,
  );
}

export { isChatMove, isPlanMove, parseCommittedMoves, parseMoveList, serializeCommittedMoves, validateMoves };
