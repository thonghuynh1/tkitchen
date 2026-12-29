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
import { ChatService, isChatEntryId } from "../index.ts";
import type { ChatEntryId } from "../index.ts";

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}

function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("bad entry id");
  return raw;
}

const fixedClock = { now: (): Date => new Date(1_700_000_000_000) };

function makeCard(cardStore: SqliteCardStore, cardId: CardId, archivedAt: string | null): void {
  cardStore.createCard({
    id: cardId,
    title: "Card",
    column: "todo",
    ownerId: userIdFromGithub(1),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt,
  });
}

function queryCount(dbPath: string, sql: string, param: string): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(sql).get(param);
    const value = row?.["n"];
    return typeof value === "number" ? value : 0;
  } finally {
    db.close();
  }
}

function orderSlipOf(dbPath: string, entryKey: string): unknown {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT order_slip FROM messages WHERE id = ?").get(entryKey)?.["order_slip"];
  } finally {
    db.close();
  }
}

describe("waiter reply entries", () => {
  it("appendWaiterEntry saves a waiter entry with no letter", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-reply-"));
    const dbPath = join(dir, "board.db");
    const cardStore = new SqliteCardStore(dbPath);
    const chatStore = new SqliteChatStore(dbPath);
    try {
      const cardId = requireCardId("card-waiter-reply-0001");
      makeCard(cardStore, cardId, null);
      const ping = chatStore.appendEntry({
        orderSlip: "test-slip-ping",
        id: requireEntryId("entry-waiter-ping-0001"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(1),
        authorLogin: "owner",
        text: "@waiter can you look at this?",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      const saved = chatStore.appendWaiterEntry({
        id: requireEntryId("wr000000000000000000000000000001"),
        cardId,
        replyToId: ping.id,
        text: "@waiter here is the answer",
        createdAt: "2026-01-01T00:02:00.000Z",
      });
      expect(saved.inserted).toBe(true);
      const entries = chatStore.listEntriesAfter(cardId, 0);
      const waiterEntry = entries.find((entry) => entry.id === saved.entry.id);
      expect(waiterEntry?.authorId).toBe("waiter");
      expect(waiterEntry?.authorLogin).toBe("waiter");
      expect(waiterEntry?.mentionsWaiter).toBe(false);
      expect(waiterEntry?.waiter).toBeNull();
      expect(waiterEntry?.replyToId).toBe(ping.id);
      expect(queryCount(dbPath, "SELECT count(*) AS n FROM waiter_delivery WHERE entry_id = ?", saved.entry.id)).toBe(
        0,
      );
      expect(orderSlipOf(dbPath, saved.entry.id)).toBeNull();
    } finally {
      chatStore.close();
      cardStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });

  it("appendWaiterEntry is idempotent on id", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-reply-idem-"));
    const dbPath = join(dir, "board.db");
    const cardStore = new SqliteCardStore(dbPath);
    const chatStore = new SqliteChatStore(dbPath);
    try {
      const cardId = requireCardId("card-waiter-reply-0002");
      makeCard(cardStore, cardId, null);
      const id = requireEntryId("wr000000000000000000000000000002");
      const first = chatStore.appendWaiterEntry({
        id,
        cardId,
        replyToId: null,
        text: "first text",
        createdAt: "2026-01-01T00:02:00.000Z",
      });
      expect(first.inserted).toBe(true);
      const second = chatStore.appendWaiterEntry({
        id,
        cardId,
        replyToId: null,
        text: "different text",
        createdAt: "2026-01-01T00:03:00.000Z",
      });
      expect(second.inserted).toBe(false);
      expect(second.entry.text).toBe("first text");
      expect(second.entry.seq).toBe(first.entry.seq);
      expect(chatStore.listEntriesAfter(cardId, 0)).toHaveLength(1);
      expect(queryCount(dbPath, "SELECT count(*) AS n FROM messages WHERE card_id = ?", cardId)).toBe(1);
    } finally {
      chatStore.close();
      cardStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });

  it("postWaiterEntry resolves the root and refuses archived", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-reply-service-"));
    const dbPath = join(dir, "board.db");
    const cardStore = new SqliteCardStore(dbPath);
    const chatStore = new SqliteChatStore(dbPath);
    try {
      const cardId = requireCardId("card-waiter-reply-0003");
      const archivedCardId = requireCardId("card-waiter-reply-0004");
      makeCard(cardStore, cardId, null);
      makeCard(cardStore, archivedCardId, "2026-01-02T00:00:00.000Z");
      const service = new ChatService({
        store: chatStore,
        cards: cardStore,
        clock: fixedClock,
        ids: { next: () => "unused-id-0001" },
      });
      const root = chatStore.appendEntry({
        orderSlip: "test-slip-root",
        id: requireEntryId("entry-waiter-root-0001"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(1),
        authorLogin: "owner",
        text: "@waiter root question",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      const reply = chatStore.appendEntry({
        orderSlip: "test-slip-reply",
        id: requireEntryId("entry-waiter-reply-0001"),
        cardId,
        replyToId: root.id,
        authorId: userIdFromGithub(1),
        authorLogin: "owner",
        text: "a reply to the root",
        mentionsWaiter: false,
        createdAt: "2026-01-01T00:02:00.000Z",
      });
      const outcome = service.postWaiterEntry({
        id: requireEntryId("wr000000000000000000000000000003"),
        cardId,
        replyToId: reply.id,
        text: "the answer",
      });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.inserted).toBe(true);
        expect(outcome.entry.replyToId).toBe(root.id);
        expect(outcome.entry.authorId).toBe("waiter");
        expect(outcome.entry.createdAt).toBe(new Date(1_700_000_000_000).toISOString());
      }
      const unknown = service.postWaiterEntry({
        id: requireEntryId("wr000000000000000000000000000004"),
        cardId,
        replyToId: requireEntryId("entry-does-not-exist-0001"),
        text: "nowhere",
      });
      expect(unknown).toEqual({ ok: false, reason: "invalid-reply-target" });
      expect(chatStore.listEntriesAfter(cardId, 0)).toHaveLength(3);

      const beforeArchived = queryCount(dbPath, "SELECT count(*) AS n FROM messages WHERE card_id = ?", archivedCardId);
      const archived = service.postWaiterEntry({
        id: requireEntryId("wr000000000000000000000000000005"),
        cardId: archivedCardId,
        replyToId: null,
        text: "too late",
      });
      expect(archived).toEqual({ ok: false, reason: "archived" });
      expect(queryCount(dbPath, "SELECT count(*) AS n FROM messages WHERE card_id = ?", archivedCardId)).toBe(
        beforeArchived,
      );

      const missing = service.postWaiterEntry({
        id: requireEntryId("wr000000000000000000000000000006"),
        cardId: requireCardId("card-waiter-missing-0001"),
        replyToId: null,
        text: "no card",
      });
      expect(missing).toEqual({ ok: false, reason: "not-found" });
    } finally {
      chatStore.close();
      cardStore.close();
      rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    }
  });
});
