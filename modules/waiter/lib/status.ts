import type { LetterStatus } from "./contract.ts";

export type WaiterWireStatus = "sending" | "received" | "not_delivered";

export type WaiterAnswer = "thinking" | "replied" | "not_answered";

export type WaiterLabelStatus = WaiterWireStatus | WaiterAnswer;

export interface WaiterLabel {
  status: WaiterLabelStatus;
  reason?: string;
  rev: number;
}

export function waiterLabelOf(
  letterStatus: LetterStatus,
  answer: WaiterAnswer | null,
  reason: string | null,
  rev: number,
): WaiterLabel {
  const status: WaiterLabelStatus = answer ?? waiterWireStatus(letterStatus);
  if (status === "not_answered" && reason !== null) return { status, reason, rev };
  return { status, rev };
}

export function waiterWireStatus(status: LetterStatus): WaiterWireStatus {
  switch (status) {
    case "pending":
      return "sending";
    case "delivered":
      return "received";
    case "failed":
      return "not_delivered";
  }
}
