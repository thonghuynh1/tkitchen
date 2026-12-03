import type { JudgeMove } from "./contract.ts";

const MAX_MOVE_TEXT = 8000;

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
