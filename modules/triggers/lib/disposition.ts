import type { PlanId, RunId } from "../../plans/index.ts";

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
export interface RouterDisposition extends DispositionFields {
  consumer: "router";
  outcome: "noted" | "handed_to_judge" | "advanced";
  meta: {
    planId: PlanId;
    runId: RunId;
    role: string;
    runOutcome: "clean" | "concern" | "failed";
    noteEntryId: string | null;
  };
}
export type Disposition = NoticeDisposition | JudgeDisposition | RouterDisposition;
