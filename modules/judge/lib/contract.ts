export type JudgeMove = { kind: "reply"; to: number; text: string } | { kind: "escalate"; to: number; reason: string };

export type JudgeReadiness = { ready: true; model: string; contextWindow: number } | { ready: false; reason: string };

export interface JudgeInput {
  sessionId: string;
  cardId: string;
  prompt: string;
  pingSeqs: number[];
}

export type JudgeOutcome =
  | { ok: true; moves: JudgeMove[]; tokens: number | null; sessionFile: string | null }
  | { ok: false; reason: "error" | "no-decide" | "aborted"; detail: string; sessionFile: string | null };

export interface JudgeRunner {
  check(): Promise<JudgeReadiness>;
  run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome>;
}
