interface DispositionFields {
  eventId: string;
  thread: string;
  filtered: boolean;
  outcomeEventId: string | null;
  ruleId: string;
  policyVersion: number;
  handbacks: string[];
  at: string;
}
export interface NoticeDisposition extends DispositionFields {
  consumer: "notice";
  outcome: string;
  meta: { behindBy: number };
}
export interface JudgeDisposition extends DispositionFields {
  consumer: "judge";
  outcome: "replied" | "escalated";
  meta: { judgmentId: string; tokens: number | null; sessionFile: string | null };
}
export type Disposition = NoticeDisposition | JudgeDisposition;
