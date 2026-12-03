import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isCardId } from "../../../cards/index.ts";
import type { CardId } from "../../../cards/index.ts";
import { isUserId } from "../../../identities/index.ts";
import type { UserId } from "../../../identities/index.ts";
import { isChatAuthorId, isChatEntryId, OrderSlipConflict } from "../contract.ts";
import type { ChatEntry, ChatEntryId, ChatStore, NewChatEntry } from "../contract.ts";
import type { LetterStatus, WaiterLetter, WaiterMailbox } from "../../../waiter/index.ts";

const BUSY_TIMEOUT_MS = 5000;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

const DDL = [
  "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id), seq INTEGER NOT NULL, parent_id TEXT REFERENCES messages(id), author_id TEXT NOT NULL, author_login TEXT NOT NULL, text TEXT NOT NULL, mentions_waiter INTEGER NOT NULL CHECK (mentions_waiter IN (0, 1)), created_at TEXT NOT NULL, UNIQUE (card_id, seq))",
  "CREATE INDEX IF NOT EXISTS messages_card_seq ON messages(card_id, seq)",
  "CREATE TABLE IF NOT EXISTS waiter_delivery (entry_id TEXT PRIMARY KEY REFERENCES messages(id), status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, delivered_at TEXT)",
];

type Row = Record<string, unknown>;

function textCol(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== "string") throw new Error("column " + name + " is not text");
  return value;
}

function nullableTextCol(row: Row, name: string): string | null {
  const value = row[name];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("column " + name + " is not text or null");
  return value;
}

function intCol(row: Row, name: string): number {
  const value = row[name];
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "bigint") return Number(value);
  throw new Error("column " + name + " is not integer");
}

function waiterFromRow(row: Row): { status: LetterStatus } | null {
  const rawStatus = row["waiter_status"];
  if (rawStatus === null || rawStatus === undefined) return null;
  if (rawStatus === "pending" || rawStatus === "delivered" || rawStatus === "failed") return { status: rawStatus };
  throw new Error("stored waiter letter status is malformed");
}

function entryFromRow(row: Row): ChatEntry {
  const rawId = textCol(row, "id");
  const rawCardId = textCol(row, "card_id");
  const rawReplyTo = nullableTextCol(row, "parent_id");
  const rawAuthorId = textCol(row, "author_id");
  if (!isChatEntryId(rawId) || !isCardId(rawCardId) || !isChatAuthorId(rawAuthorId)) {
    throw new Error("stored chat row is malformed");
  }
  let replyToId: ChatEntryId | null = null;
  if (rawReplyTo !== null) {
    if (!isChatEntryId(rawReplyTo)) throw new Error("stored chat reply id is malformed");
    replyToId = rawReplyTo;
  }
  return {
    id: rawId,
    cardId: rawCardId,
    seq: intCol(row, "seq"),
    replyToId,
    authorId: rawAuthorId,
    authorLogin: textCol(row, "author_login"),
    text: textCol(row, "text"),
    mentionsWaiter: intCol(row, "mentions_waiter") === 1,
    createdAt: textCol(row, "created_at"),
    waiter: waiterFromRow(row),
  };
}

function letterFromRow(row: Row): WaiterLetter {
  const rawEntryId = textCol(row, "entry_id");
  const rawCardId = textCol(row, "card_id");
  const rawAuthorId = textCol(row, "author_id");
  const rawStatus = textCol(row, "status");
  if (!isCardId(rawCardId) || !isUserId(rawAuthorId)) throw new Error("stored waiter letter row is malformed");
  let status: LetterStatus;
  if (rawStatus === "pending" || rawStatus === "delivered" || rawStatus === "failed") status = rawStatus;
  else throw new Error("stored waiter letter status is malformed");
  return {
    entryId: rawEntryId,
    cardId: rawCardId,
    seq: intCol(row, "seq"),
    authorId: rawAuthorId,
    text: textCol(row, "text"),
    createdAt: textCol(row, "created_at"),
    status,
    attempts: intCol(row, "attempts"),
    dueAt: textCol(row, "due_at"),
  };
}

export class SqliteChatStore implements ChatStore, WaiterMailbox {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = " + String(BUSY_TIMEOUT_MS));
    this.runInTx(() => {
      for (const stmt of DDL) this.db.exec(stmt);
      if (
        !this.db
          .prepare("PRAGMA table_info(messages)")
          .all()
          .some((column) => column["name"] === "order_slip")
      ) {
        this.db.exec("ALTER TABLE messages ADD COLUMN order_slip TEXT");
      }
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS messages_order_slip ON messages(card_id, author_id, order_slip) WHERE order_slip IS NOT NULL",
      );
    });
  }

  close(): void {
    this.db.close();
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getEntry(cardId: CardId, entryId: ChatEntryId): ChatEntry | null {
    const row = this.db
      .prepare(
        "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.card_id = ? AND m.id = ?",
      )
      .get(cardId, entryId);
    if (row === undefined) return null;
    return entryFromRow(row);
  }

  getEntryByOrderSlip(cardId: CardId, authorId: UserId, orderSlip: string): ChatEntry | null {
    const row = this.db
      .prepare(
        "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.card_id = ? AND m.author_id = ? AND m.order_slip = ?",
      )
      .get(cardId, authorId, orderSlip);
    return row === undefined ? null : entryFromRow(row);
  }

  appendEntry(entry: NewChatEntry): ChatEntry {
    try {
      return this.runInTx(() => {
        const seqRow = this.db
          .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE card_id = ?")
          .get(entry.cardId);
        const seq = seqRow === undefined ? 1 : intCol(seqRow, "next_seq");
        const saved = this.db
          .prepare(
            "INSERT INTO messages (id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, order_slip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, NULL AS waiter_status",
          )
          .get(
            entry.id,
            entry.cardId,
            seq,
            entry.replyToId,
            entry.authorId,
            entry.authorLogin,
            entry.text,
            entry.mentionsWaiter ? 1 : 0,
            entry.createdAt,
            entry.orderSlip,
          );
        if (saved === undefined) throw new Error("chat append did not return an entry");
        if (entry.mentionsWaiter) {
          this.db
            .prepare(
              "INSERT INTO waiter_delivery (entry_id, status, attempts, due_at, delivered_at) VALUES (?, 'pending', 0, ?, NULL)",
            )
            .run(entry.id, entry.createdAt);
        }
        const savedEntry = entryFromRow(saved);
        if (entry.mentionsWaiter) savedEntry.waiter = { status: "pending" };
        return savedEntry;
      });
    } catch (error) {
      if (
        error instanceof Error &&
        "errcode" in error &&
        error.errcode === SQLITE_CONSTRAINT_UNIQUE &&
        error.message === "UNIQUE constraint failed: messages.card_id, messages.author_id, messages.order_slip"
      ) {
        throw new OrderSlipConflict("Order slip already saved", { cause: error });
      }
      throw error;
    }
  }

  appendWaiterEntry(input: {
    id: ChatEntryId;
    cardId: CardId;
    replyToId: ChatEntryId | null;
    text: string;
    createdAt: string;
  }): { entry: ChatEntry; inserted: boolean } {
    return this.runInTx(() => {
      const seqRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE card_id = ?")
        .get(input.cardId);
      const seq = seqRow === undefined ? 1 : intCol(seqRow, "next_seq");
      const writeOutcome = this.db
        .prepare(
          "INSERT OR IGNORE INTO messages (id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, order_slip) VALUES (?, ?, ?, ?, 'waiter', 'waiter', ?, 0, ?, NULL)",
        )
        .run(input.id, input.cardId, seq, input.replyToId, input.text, input.createdAt);
      const row = this.db
        .prepare(
          "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.id = ?",
        )
        .get(input.id);
      if (row === undefined) throw new Error("waiter entry was not saved");
      return { entry: entryFromRow(row), inserted: writeOutcome.changes === 1 };
    });
  }

  dueLetters(now: Date): WaiterLetter[] {
    const rows = this.db
      .prepare(
        "SELECT w.entry_id AS entry_id, m.card_id AS card_id, m.seq AS seq, m.author_id AS author_id, m.text AS text, m.created_at AS created_at, w.status AS status, w.attempts AS attempts, w.due_at AS due_at FROM waiter_delivery w JOIN messages m ON m.id = w.entry_id WHERE w.status = 'pending' AND w.due_at <= ? ORDER BY w.due_at ASC, m.seq ASC",
      )
      .all(now.toISOString());
    return rows.map((row) => letterFromRow(row));
  }

  nextPendingDueAt(): Date | null {
    const row = this.db.prepare("SELECT MIN(due_at) AS next_due FROM waiter_delivery WHERE status = 'pending'").get();
    const value = row?.["next_due"];
    return typeof value === "string" ? new Date(value) : null;
  }

  markDelivered(entryKey: string, at: Date): void {
    this.db
      .prepare("UPDATE waiter_delivery SET status = 'delivered', delivered_at = ? WHERE entry_id = ?")
      .run(at.toISOString(), entryKey);
  }

  recordFailure(entryKey: string, attempts: number, dueAt: Date): void {
    this.db
      .prepare("UPDATE waiter_delivery SET attempts = ?, due_at = ? WHERE entry_id = ?")
      .run(attempts, dueAt.toISOString(), entryKey);
  }

  requeue(entryKey: string, now: Date): "requeued" | "not-retryable" {
    const update = this.db
      .prepare(
        "UPDATE waiter_delivery SET status = 'pending', attempts = 0, due_at = ? WHERE entry_id = ? AND status = 'failed'",
      )
      .run(now.toISOString(), entryKey);
    return update.changes === 1 ? "requeued" : "not-retryable";
  }

  markFailed(entryKey: string): void {
    this.db.prepare("UPDATE waiter_delivery SET status = 'failed' WHERE entry_id = ?").run(entryKey);
  }

  listEntriesAfter(cardId: CardId, afterSeq: number): ChatEntry[] {
    const rows = this.db
      .prepare(
        "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.card_id = ? AND m.seq > ? ORDER BY m.seq ASC",
      )
      .all(cardId, afterSeq);
    return rows.map((row) => entryFromRow(row));
  }
}
