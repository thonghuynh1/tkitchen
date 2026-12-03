import type { BoardTrigger, JudgeDisposition, JudgeSessionRow, PingAnswerRow } from "../../triggers/index.ts";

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

export interface JudgeStore {
  takeHold(card: string, token: string, at: string): boolean;
  releaseHold(card: string, token: string): void;
  startSession(input: {
    id: string;
    cardId: string;
    triggerIds: string[];
    startedAt: string;
    deadlineAt: string;
  }): void;
  applyJudgment(input: {
    sessionId: string;
    token: string;
    movesJson: string;
    triggerIds: string[];
    dispositions: JudgeDisposition[];
    tokens: number | null;
    sessionFile: string | null;
    now: string;
  }): "applied" | "refused";
  failSession(input: { sessionId: string; token: string; failure: string; reason: string; endedAt: string }): void;
  markNotAnswered(input: { triggerIds: string[]; cardId: string; reason: string }): void;
  clearNotAnswered(trigger: string): boolean;
  eligiblePings(): BoardTrigger[];
  unpostedSessions(): JudgeSessionRow[];
  markPosted(session: string, posted: "posted" | "suppressed", at: string): void;
  startsSince(card: string, since: string): number;
  pingAnswers(): PingAnswerRow[];
  recoverAtStart(now: string): void;
  abandonRunning(sessionIds: string[], now: string): void;
}

export interface JudgeRunner {
  check(): Promise<JudgeReadiness>;
  run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome>;
}

export interface JudgeLabels {
  setAnswer(
    cardKey: string,
    entryKey: string,
    answer: "thinking" | "replied" | "not_answered" | null,
    reason: string | null,
  ): void;
}

export interface JudgeReplies {
  post(input: { id: string; cardId: string; replyToId: string | null; text: string }): "posted" | "archived";
}

export interface JudgeCards {
  isLive(cardKey: string): boolean;
}

export interface JudgeChatEntry {
  entryId: string;
  seq: number;
  authorLogin: string;
  at: string;
  replyToId: string | null;
  text: string;
}

export interface JudgeChat {
  lines(cardKey: string): JudgeChatEntry[];
}

export interface JudgeOwner {
  login(): string | null;
}

export interface JudgeCaps {
  maxParallel: number;
  maxPerHour: number;
  timeoutMs: number;
}
