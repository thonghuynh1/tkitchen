import { createHash } from "node:crypto";
import type { CardId } from "../../cards/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import type { WaiterLetter } from "./contract.ts";

export function waiterPingId(cardId: CardId, entryKey: string): string {
  return createHash("sha256")
    .update("board-waiter\0" + cardId + "\0" + entryKey, "utf8")
    .digest("hex");
}

export function waiterPing(letter: WaiterLetter, machine: string): BoardTrigger {
  return {
    id: waiterPingId(letter.cardId, letter.entryId),
    source: "board",
    threads: ["board:" + letter.cardId],
    actor: letter.authorId,
    human: true,
    addressed: "direct",
    at: letter.createdAt,
    text: letter.text,
    channel: null,
    url: null,
    machine,
    meta: { cardId: letter.cardId, entryId: letter.entryId, seq: letter.seq },
  };
}
