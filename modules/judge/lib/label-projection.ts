import type { PingAnswerState } from "../../triggers/index.ts";

interface LabelWrite {
  readonly answer: "thinking" | "replied" | "not_answered" | null;
  readonly reason: string | null;
}

const REPLY_DELAY_FIRST_MS = 1000;
const REPLY_DELAY_SECOND_MS = 2000;
const REPLY_DELAY_THIRD_MS = 4000;
const REPLY_DELAY_FOURTH_MS = 8000;
const REPLY_DELAYS_MS: readonly number[] = [
  REPLY_DELAY_FIRST_MS,
  REPLY_DELAY_SECOND_MS,
  REPLY_DELAY_THIRD_MS,
  REPLY_DELAY_FOURTH_MS,
];
const REPLY_STEADY_DELAY_MS = 30_000;

function retryDelay(attempt: number): number {
  return REPLY_DELAYS_MS[attempt] ?? REPLY_STEADY_DELAY_MS;
}

function labelWriteFor(state: PingAnswerState, posted: boolean, reason: string | null): LabelWrite {
  if (state === "judged") {
    if (posted) {
      return { answer: "replied", reason: null };
    }
    return { answer: "thinking", reason: null };
  }
  if (state === "not_answered") {
    return { answer: "not_answered", reason };
  }
  return { answer: "thinking", reason: null };
}

export { labelWriteFor, retryDelay };
export type { LabelWrite };
