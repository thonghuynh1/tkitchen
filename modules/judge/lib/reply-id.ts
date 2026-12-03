import { createHash } from "node:crypto";

const REPLY_ID_LENGTH = 32;

export function waiterReplyId(session: string, moveIndex: number): string {
  return createHash("sha256")
    .update("judge-reply\0" + session + "\0" + String(moveIndex), "utf8")
    .digest("hex")
    .slice(0, REPLY_ID_LENGTH);
}
