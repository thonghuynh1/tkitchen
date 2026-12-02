import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import type { Viewer } from "../../identities/index.ts";
import { SqliteChatStore } from "../adapters.ts";
import { ChatService } from "../index.ts";

it("slice-1 board.db gains order_slip and waiter_delivery without losing rows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tkitchen-chat-upgrade-"));
  const path = join(dir, "board.db");
  const cardId = "legacy-card-01";
  if (!isCardId(cardId)) throw new Error("bad test card id");
  const owner: Viewer = { user: { id: userIdFromGithub(1), githubId: 1, login: "owner" }, isOwner: true };
  const createdAt = "2026-01-01T00:00:00.000Z";
  const cards = new SqliteCardStore(path);
  const db = new DatabaseSync(path);
  try {
    cards.createCard({
      id: cardId,
      title: "Legacy",
      column: "todo",
      ownerId: owner.user.id,
      createdAt,
      updatedAt: createdAt,
      archivedAt: null,
    });
    const legacy = [
      { id: "legacy-entry-1", replyToId: null, text: "first", mentionsWaiter: false },
      { id: "legacy-entry-2", replyToId: "legacy-entry-1", text: "reply", mentionsWaiter: false },
      { id: "legacy-entry-3", replyToId: null, text: "@waiter legacy", mentionsWaiter: true },
    ].map((entry, index) => ({
      ...entry,
      cardId,
      seq: index + 1,
      authorId: owner.user.id,
      authorLogin: "owner",
      createdAt,
      waiter: null,
    }));
    db.exec(
      "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id), seq INTEGER NOT NULL, parent_id TEXT REFERENCES messages(id), author_id TEXT NOT NULL, author_login TEXT NOT NULL, text TEXT NOT NULL, mentions_waiter INTEGER NOT NULL CHECK (mentions_waiter IN (0, 1)), created_at TEXT NOT NULL, UNIQUE (card_id, seq))",
    );
    db.exec("CREATE INDEX IF NOT EXISTS messages_card_seq ON messages(card_id, seq)");
    const insert = db.prepare("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const entry of legacy) {
      insert.run(
        entry.id,
        cardId,
        entry.seq,
        entry.replyToId,
        entry.authorId,
        entry.authorLogin,
        entry.text,
        entry.mentionsWaiter ? 1 : 0,
        createdAt,
      );
    }

    const upgraded = new SqliteChatStore(path);
    try {
      expect(upgraded.listEntriesAfter(cardId, 0)).toEqual(legacy);
      expect(db.prepare("SELECT order_slip FROM messages ORDER BY seq").all()).toEqual(
        legacy.map(() => ({ order_slip: null })),
      );
      expect(db.prepare("SELECT * FROM waiter_delivery").all()).toEqual([]);
      const clock = { now: () => new Date(createdAt) };
      const chat = new ChatService({ store: upgraded, cards, clock, ids: { next: () => "new-entry-04" } });
      const posted = chat.postEntry(owner, { cardId, text: "@waiter new", replyToId: null, orderSlip: "new-slip-04" });
      expect(posted).toMatchObject({ ok: true, repeated: false, entry: { seq: 4 } });
      expect(upgraded.dueLetters(clock.now())).toHaveLength(1);
    } finally {
      upgraded.close();
    }

    const rows = db.prepare("SELECT * FROM messages ORDER BY seq");
    const before = rows.all();
    const reopened = new SqliteChatStore(path);
    try {
      expect(rows.all()).toEqual(before);
      expect(reopened.dueLetters(new Date(createdAt))).toHaveLength(1);
    } finally {
      reopened.close();
    }
  } finally {
    db.close();
    cards.close();
    await rm(dir, { recursive: true, force: true });
  }
});
