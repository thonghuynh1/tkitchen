import { waiterWireStatus } from "../../waiter/index.ts";
import type { ChatEntry } from "./contract.ts";

export function wireChatEntry(entry: ChatEntry): Record<string, unknown> {
  return {
    id: entry.id,
    cardId: entry.cardId,
    seq: entry.seq,
    parentId: entry.replyToId,
    authorId: entry.authorId,
    authorLogin: entry.authorLogin,
    text: entry.text,
    mentionsWaiter: entry.mentionsWaiter,
    createdAt: entry.createdAt,
    waiter: entry.waiter === null ? null : { status: waiterWireStatus(entry.waiter.status) },
  };
}
