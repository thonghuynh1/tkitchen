export type PingAnswerState = "judging" | "judged" | "not_answered";
export interface PingAnswerRow {
  triggerId: string;
  cardId: string;
  entryId: string;
  state: PingAnswerState;
  sessionId: string | null;
  reason: string | null;
  posted: boolean;
}
export interface JudgeSessionRow {
  id: string;
  cardId: string;
  status: "running" | "applied" | "failed";
  movesJson: string | null;
  failure: string | null;
  sessionFile: string | null;
  tokens: number | null;
  startedAt: string;
  deadlineAt: string;
  endedAt: string | null;
  postOutcome: "posted" | "suppressed" | null;
  postedAt: string | null;
}
