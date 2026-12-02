import type { LetterStatus } from "./contract.ts";

export type WaiterWireStatus = "sending" | "received" | "not_delivered";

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
