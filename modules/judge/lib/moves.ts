import type { JudgeMove } from "./contract.ts";

const MAX_MOVE_TEXT = 8000;

function replyMove(record: Readonly<Record<string, unknown>>, to: number): JudgeMove | null {
  if (record["kind"] === "reply" && typeof record["text"] === "string") {
    return { kind: "reply", text: record["text"], to };
  }
  return null;
}

function escalateMove(record: Readonly<Record<string, unknown>>, to: number): JudgeMove | null {
  if (record["kind"] === "escalate" && typeof record["reason"] === "string") {
    return { kind: "escalate", reason: record["reason"], to };
  }
  return null;
}

function toMove(item: unknown): JudgeMove | null {
  if (typeof item !== "object" || item === null) {
    return null;
  }
  const record: Record<string, unknown> = { ...item };
  const { to } = record;
  if (typeof to !== "number") {
    return null;
  }
  return replyMove(record, to) ?? escalateMove(record, to);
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

export function parseMoves(json: string | null): JudgeMove[] | null {
  if (json === null) {
    return null;
  }
  const parsed: unknown = parseJson(json);
  if (!Array.isArray(parsed)) {
    return null;
  }
  return collectMoves(parsed);
}

export function validateMoves(moves: JudgeMove[], pingSeqs: number[]): { ok: true } | { ok: false; error: string } {
  if (moves.length !== pingSeqs.length) {
    return { ok: false, error: "decide must carry exactly one move per ping" };
  }
  const wanted = new Set(pingSeqs);
  const seen = new Set<number>();
  for (const move of moves) {
    if (!wanted.has(move.to))
      return { ok: false, error: "move targets a ping outside the session: " + String(move.to) };
    if (seen.has(move.to)) return { ok: false, error: "duplicate move for ping " + String(move.to) };
    seen.add(move.to);
    const body = move.kind === "reply" ? move.text : move.reason;
    const trimmed = body.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_MOVE_TEXT) {
      return { ok: false, error: "move text must be 1-8000 characters" };
    }
  }
  return { ok: true };
}
