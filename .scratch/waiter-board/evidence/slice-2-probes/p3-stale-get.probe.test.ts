import { expect, it } from "vitest";
import { mergeChatEntries } from "../../../../src/lib/board-state.ts";
import { parseWebChatEntry } from "../../../../modules/chat/web.ts";

it("P3 merging the stale GET snapshot does not regress the SSE-updated label", () => {
  const sending = parseWebChatEntry({
    id: "entry-stale-0001", cardId: "card-stale-0001", seq: 1, parentId: null,
    authorId: "github:1", authorLogin: "owner", text: "@waiter hi", mentionsWaiter: true,
    createdAt: "2026-01-01T00:00:00.000Z", waiter: { status: "sending" },
  });
  if (sending === null) throw new Error("invalid fixture");
  const merged = mergeChatEntries([{ ...sending, waiter: { status: "received" } }], [sending]);
  expect(merged).toHaveLength(1);
  expect(merged[0]?.waiter?.status).toBe("received");
});
