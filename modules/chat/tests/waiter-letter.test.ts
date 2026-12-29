import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { SqliteChatStore } from "../adapters.ts";
import { isChatEntryId } from "../index.ts";
import type { ChatEntryId } from "../index.ts";

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}
function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("bad entry id");
  return raw;
}

function letterRows(dbPath: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT entry_id, status, attempts, due_at FROM waiter_delivery ORDER BY entry_id").all();
  } finally {
    db.close();
  }
}
function entryCount(dbPath: string): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM messages").get();
    return typeof row?.["n"] === "number" ? row["n"] : 0;
  } finally {
    db.close();
  }
}

describe("waiter letter in SqliteChatStore", () => {
  it("appendEntry writes the letter in the same transaction", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-letter-"));
    const dbPath = join(dir, "board.db");
    const cardStore = new SqliteCardStore(dbPath);
    const chatStore = new SqliteChatStore(dbPath);
    try {
      const cardId = requireCardId("card-letter-0001");
      cardStore.createCard({
        id: cardId,
        title: "Card",
        column: "todo",
        ownerId: userIdFromGithub(1),
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      const waiterEntry = chatStore.appendEntry({
        orderSlip: "test-slip-1",
        id: requireEntryId("entry-letter-0001"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(1),
        authorLogin: "owner",
        text: "@waiter can you look at this?",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      expect(waiterEntry.seq).toBe(1);
      let rows = letterRows(dbPath);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.["entry_id"]).toBe(waiterEntry.id);
      expect(rows[0]?.["status"]).toBe("pending");
      expect(rows[0]?.["attempts"]).toBe(0);
      expect(rows[0]?.["due_at"]).toBe("2026-01-01T00:01:00.000Z");

      chatStore.appendEntry({
        orderSlip: "test-slip-2",
        id: requireEntryId("entry-letter-0002"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(1),
        authorLogin: "owner",
        text: "hello",
        mentionsWaiter: false,
        createdAt: "2026-01-01T00:02:00.000Z",
      });
      rows = letterRows(dbPath);
      expect(rows).toHaveLength(1);
      expect(entryCount(dbPath)).toBe(2);
    } finally {
      chatStore.close();
      cardStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });

  it("rolls back the message when the letter insert fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-letter-fail-"));
    const dbPath = join(dir, "board.db");
    const cardStore = new SqliteCardStore(dbPath);
    const chatStore = new SqliteChatStore(dbPath);
    const guard = new DatabaseSync(dbPath);
    try {
      const cardId = requireCardId("card-letter-0002");
      cardStore.createCard({
        id: cardId,
        title: "Card",
        column: "todo",
        ownerId: userIdFromGithub(1),
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      guard.exec(
        "CREATE TRIGGER fail_waiter_letter BEFORE INSERT ON waiter_delivery BEGIN SELECT RAISE(ABORT, 'boom'); END",
      );
      expect(() =>
        chatStore.appendEntry({
          orderSlip: "test-slip-3",
          id: requireEntryId("entry-letter-0003"),
          cardId,
          replyToId: null,
          authorId: userIdFromGithub(1),
          authorLogin: "owner",
          text: "@waiter will fail",
          mentionsWaiter: true,
          createdAt: "2026-01-01T00:01:00.000Z",
        }),
      ).toThrow();
      expect(entryCount(dbPath)).toBe(0);
      expect(letterRows(dbPath)).toHaveLength(0);
    } finally {
      guard.close();
      chatStore.close();
      cardStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });
});
