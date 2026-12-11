import type { CardId } from "../../cards/index.ts";
import { isUserId } from "../../identities/index.ts";
import type { UserId } from "../../identities/index.ts";
import type { WaiterLabel } from "../../waiter/index.ts";

export type ChatEntryId = string & { readonly chatEntryIdBrand: "ChatEntryId" };

const CHAT_ENTRY_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/;

export function isChatEntryId(value: string): value is ChatEntryId {
  return CHAT_ENTRY_ID_PATTERN.test(value);
}

export type ChatAuthorId = UserId | "waiter";

export function isChatAuthorId(value: string): value is ChatAuthorId {
  return isUserId(value) || value === "waiter";
}

export interface ChatEntry {
  id: ChatEntryId;
  cardId: CardId;
  seq: number;
  replyToId: ChatEntryId | null;
  authorId: ChatAuthorId;
  authorLogin: string;
  text: string;
  mentionsWaiter: boolean;
  createdAt: string;
  waiter: WaiterLabel | null;
}

export type NewChatEntry = Omit<ChatEntry, "seq" | "waiter"> & { orderSlip: string };

export class OrderSlipConflict extends Error {}

export interface ChatStore {
  getEntry(cardId: CardId, entryId: ChatEntryId): ChatEntry | null;
  getEntryByOrderSlip(cardId: CardId, authorId: UserId, orderSlip: string): ChatEntry | null;
  appendEntry(entry: NewChatEntry): ChatEntry;
  appendWaiterEntry(input: {
    id: ChatEntryId;
    cardId: CardId;
    replyToId: ChatEntryId | null;
    text: string;
    createdAt: string;
  }): { entry: ChatEntry; inserted: boolean };
  listEntriesAfter(cardId: CardId, afterSeq: number): ChatEntry[];
  readonly readEntriesBefore: (cardId: CardId, beforeSeq: number, limit: number) => ChatEntry[];
  readonly searchEntries: (cardId: CardId, query: string, limit: number) => ChatEntry[];
  waiterLabel(entryKey: string): WaiterLabel | null;
}

export interface ChatCardAccess {
  getCard(cardId: CardId): { archivedAt: string | null } | null;
  isMember(cardId: CardId, userId: UserId): boolean;
}
