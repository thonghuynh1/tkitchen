import { describe, expect, it } from "vitest";
import { isWebChatEntryId } from "../../../modules/chat/web.ts";
import type { WebChatEntry } from "../../../modules/chat/web.ts";
import { mergeChatEntries } from "../../../src/lib/board-state.ts";

function entryWith(waiter: WebChatEntry["waiter"]): WebChatEntry {
  const rawId = "entry-merge-0001";
  if (!isWebChatEntryId(rawId)) throw new Error("bad entry id");
  return {
    id: rawId,
    cardId: "card-merge-0001",
    seq: 1,
    replyToId: null,
    authorId: "github:1",
    authorLogin: "owner",
    text: "@waiter hi",
    mentionsWaiter: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    waiter,
  };
}

describe("mergeChatEntries waiter label", () => {
  it("mergeChatEntries keeps the higher waiter rev", () => {
    const current = entryWith({ status: "replied", rev: 3 });
    const stale = entryWith({ status: "thinking", rev: 2 });
    expect(mergeChatEntries([current], [stale])[0]?.waiter).toEqual({ status: "replied", rev: 3 });

    const newer = entryWith({ status: "not_answered", reason: "waiter error", rev: 4 });
    expect(mergeChatEntries([current], [newer])[0]?.waiter).toEqual({
      status: "not_answered",
      reason: "waiter error",
      rev: 4,
    });

    const equal = entryWith({ status: "thinking", rev: 3 });
    expect(mergeChatEntries([current], [equal])[0]?.waiter).toEqual({ status: "replied", rev: 3 });
  });
});
