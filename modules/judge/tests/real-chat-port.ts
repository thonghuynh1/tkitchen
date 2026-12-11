import type { JudgeChat, JudgeChatEntry } from "../index.ts";
import type { ChatEntry } from "../../chat/index.ts";
import type { SqliteChatStore } from "../../chat/adapters.ts";
import { isCardId } from "../../cards/index.ts";

interface StoredLine {
  readonly authorLogin: string;
  readonly createdAt: string;
  readonly id: ChatEntry["id"];
  readonly replyToId: ChatEntry["replyToId"];
  readonly seq: number;
  readonly text: string;
}

const FROM_START = 0;

function cardOf(raw: string): ChatEntry["cardId"] {
  if (!isCardId(raw)) {
    throw new TypeError("bad card id");
  }
  return raw;
}

function toLines(entries: readonly StoredLine[]): JudgeChatEntry[] {
  return entries.map((entry: StoredLine) => ({
    at: entry.createdAt,
    authorLogin: entry.authorLogin,
    entryId: entry.id,
    replyToId: entry.replyToId,
    seq: entry.seq,
    text: entry.text,
  }));
}

export function realChatPort(store: SqliteChatStore): JudgeChat {
  return {
    lines: (card) => toLines(store.listEntriesAfter(cardOf(card), FROM_START)),
    readBefore: (card, beforeSeq, limit) => toLines(store.readEntriesBefore(cardOf(card), beforeSeq, limit)),
    search: (card, query, limit) => toLines(store.searchEntries(cardOf(card), query, limit)),
  };
}
