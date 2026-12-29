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

const CREATED_AT = "2026-01-01T00:00:00.000Z";

function seedCard(dbPath: string, cardId: CardId): void {
  const cardStore = new SqliteCardStore(dbPath);
  try {
    cardStore.createCard({
      id: cardId,
      title: "Card",
      column: "todo",
      ownerId: userIdFromGithub(1),
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      archivedAt: null,
    });
  } finally {
    cardStore.close();
  }
}

function appendPing(chatStore: SqliteChatStore, cardId: CardId, id: ChatEntryId, slip: string): ChatEntryId {
  chatStore.appendEntry({
    orderSlip: slip,
    id,
    cardId,
    replyToId: null,
    authorId: userIdFromGithub(1),
    authorLogin: "owner",
    text: "@waiter can you look at this?",
    mentionsWaiter: true,
    createdAt: CREATED_AT,
  });
  return id;
}

describe("waiter label projection", () => {
  it("upgrades a slice-2 board.db in place", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-label-upgrade-"));
    const dbPath = join(dir, "board.db");
    const cardId = requireCardId("card-label-0001");
    seedCard(dbPath, cardId);
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.exec(
        "CREATE TABLE messages (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id), seq INTEGER NOT NULL, parent_id TEXT REFERENCES messages(id), author_id TEXT NOT NULL, author_login TEXT NOT NULL, text TEXT NOT NULL, mentions_waiter INTEGER NOT NULL CHECK (mentions_waiter IN (0, 1)), created_at TEXT NOT NULL, order_slip TEXT, UNIQUE (card_id, seq))",
      );
      legacy.exec(
        "CREATE TABLE waiter_delivery (entry_id TEXT PRIMARY KEY REFERENCES messages(id), status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, delivered_at TEXT)",
      );
      const insertEntry = legacy.prepare(
        "INSERT INTO messages (id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, order_slip) VALUES (?, ?, ?, NULL, ?, 'owner', ?, 1, ?, ?)",
      );
      insertEntry.run("entry-label-0001", cardId, 1, userIdFromGithub(1), "@waiter one", CREATED_AT, "slip-label-1");
      insertEntry.run("entry-label-0002", cardId, 2, userIdFromGithub(1), "@waiter two", CREATED_AT, "slip-label-2");
      const insertLetter = legacy.prepare(
        "INSERT INTO waiter_delivery (entry_id, status, attempts, due_at, delivered_at) VALUES (?, ?, 0, ?, ?)",
      );
      insertLetter.run("entry-label-0001", "delivered", CREATED_AT, CREATED_AT);
      insertLetter.run("entry-label-0002", "failed", CREATED_AT, null);
    } finally {
      legacy.close();
    }

    const chatStore = new SqliteChatStore(dbPath);
    try {
      const check = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const columns = check
          .prepare("PRAGMA table_info(waiter_delivery)")
          .all()
          .map((column) => column["name"]);
        expect(columns).toContain("answer");
        expect(columns).toContain("answer_reason");
        expect(columns).toContain("waiter_rev");
        expect(check.prepare("SELECT entry_id, status FROM waiter_delivery ORDER BY entry_id").all()).toEqual([
          { entry_id: "entry-label-0001", status: "delivered" },
          { entry_id: "entry-label-0002", status: "failed" },
        ]);
      } finally {
        check.close();
      }
      expect(chatStore.waiterLabel("entry-label-0001")).toEqual({ status: "received", rev: 0 });
      expect(chatStore.waiterLabel("entry-label-0002")).toEqual({ status: "not_delivered", rev: 0 });
      const entries = chatStore.listEntriesAfter(cardId, 0);
      expect(entries.map((entry) => entry.waiter)).toEqual([
        { status: "received", rev: 0 },
        { status: "not_delivered", rev: 0 },
      ]);
    } finally {
      chatStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });

  it("rev rises on every change and never resets", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-label-rev-"));
    const dbPath = join(dir, "board.db");
    const cardId = requireCardId("card-label-0002");
    seedCard(dbPath, cardId);
    const chatStore = new SqliteChatStore(dbPath);
    const entryId = appendPing(chatStore, cardId, requireEntryId("entry-label-0010"), "slip-label-10");
    try {
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "sending", rev: 0 });
      chatStore.markDelivered(entryId, new Date(CREATED_AT));
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "received", rev: 1 });
      expect(chatStore.setAnswer(entryId, "thinking", null)).toBe(2);
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "thinking", rev: 2 });
      expect(chatStore.setAnswer(entryId, "not_answered", "waiter error")).toBe(3);
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "not_answered", reason: "waiter error", rev: 3 });
      expect(chatStore.setAnswer(entryId, null, null)).toBe(4);
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "received", rev: 4 });
      expect(chatStore.setAnswer(entryId, "replied", null)).toBe(5);
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "replied", rev: 5 });
      expect(chatStore.listEntriesAfter(cardId, 0)[0]?.waiter).toEqual({ status: "replied", rev: 5 });
      expect(chatStore.getEntry(cardId, entryId)?.waiter).toEqual({ status: "replied", rev: 5 });
    } finally {
      chatStore.close();
    }
    const reopened = new SqliteChatStore(dbPath);
    try {
      expect(reopened.waiterLabel(entryId)).toEqual({ status: "replied", rev: 5 });
    } finally {
      reopened.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });

  it("rev rises on failure, give-up and retry, and a no-op retry keeps it", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-label-retry-"));
    const dbPath = join(dir, "board.db");
    const cardId = requireCardId("card-label-0003");
    seedCard(dbPath, cardId);
    const chatStore = new SqliteChatStore(dbPath);
    try {
      const entryId = appendPing(chatStore, cardId, requireEntryId("entry-label-0020"), "slip-label-20");
      chatStore.recordFailure(entryId, 1, new Date(CREATED_AT));
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "sending", rev: 1 });
      chatStore.markFailed(entryId);
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "not_delivered", rev: 2 });
      expect(chatStore.requeue(entryId, new Date(CREATED_AT))).toBe("requeued");
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "sending", rev: 3 });
      expect(chatStore.requeue(entryId, new Date(CREATED_AT))).toBe("not-retryable");
      expect(chatStore.waiterLabel(entryId)).toEqual({ status: "sending", rev: 3 });
      expect(chatStore.waiterLabel("entry-label-9999")).toBeNull();
    } finally {
      chatStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });
});
