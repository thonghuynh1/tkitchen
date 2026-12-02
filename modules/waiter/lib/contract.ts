import type { CardId } from "../../cards/index.ts";
import type { UserId } from "../../identities/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";

export type LetterStatus = "pending" | "delivered" | "failed";

export interface WaiterLetter {
  entryId: string;
  cardId: CardId;
  seq: number;
  authorId: UserId;
  text: string;
  createdAt: string;
  status: LetterStatus;
  attempts: number;
  dueAt: string;
}

export interface WaiterMailbox {
  dueLetters(now: Date): WaiterLetter[];
  nextPendingDueAt(): Date | null;
  markDelivered(entryKey: string, at: Date): void;
  recordFailure(entryKey: string, attempts: number, dueAt: Date): void;
  markFailed(entryKey: string): void;
  requeue(entryKey: string, now: Date): "requeued" | "not-retryable";
}

export interface KitchenInbox {
  insertTrigger(trigger: BoardTrigger): void;
  hasTrigger(key: string): boolean;
}
