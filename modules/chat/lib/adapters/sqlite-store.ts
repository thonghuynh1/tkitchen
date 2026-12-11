import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isCardId } from "../../../cards/index.ts";
import type { CardId } from "../../../cards/index.ts";
import { isUserId } from "../../../identities/index.ts";
import type { UserId } from "../../../identities/index.ts";
import { isChatAuthorId, isChatEntryId, OrderSlipConflict } from "../contract.ts";
import type { ChatEntry, ChatEntryId, ChatStore, NewChatEntry } from "../contract.ts";
import { waiterLabelOf } from "../../../waiter/index.ts";
import type { LetterStatus, WaiterAnswer, WaiterLabel, WaiterLetter, WaiterMailbox } from "../../../waiter/index.ts";

const BUSY_TIMEOUT_MS = 5000;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

const DDL = [
  "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id), seq INTEGER NOT NULL, parent_id TEXT REFERENCES messages(id), author_id TEXT NOT NULL, author_login TEXT NOT NULL, text TEXT NOT NULL, mentions_waiter INTEGER NOT NULL CHECK (mentions_waiter IN (0, 1)), created_at TEXT NOT NULL, UNIQUE (card_id, seq))",
  "CREATE INDEX IF NOT EXISTS messages_card_seq ON messages(card_id, seq)",
  "CREATE TABLE IF NOT EXISTS waiter_delivery (entry_id TEXT PRIMARY KEY REFERENCES messages(id), status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, delivered_at TEXT)",
];

const ENTRY_SELECT =
  "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status, w.answer AS waiter_answer, w.answer_reason AS waiter_answer_reason, w.waiter_rev AS waiter_rev FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE ";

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

function waiterFromRow(row: Row): WaiterLabel | null {
  const rawStatus = row["waiter_status"];
  if (rawStatus === null || rawStatus === undefined) return null;
  if (rawStatus !== "pending" && rawStatus !== "delivered" && rawStatus !== "failed") {
    throw new Error("stored waiter letter status is malformed");
  }
  const rawAnswer = row["waiter_answer"];
  let answer: WaiterAnswer | null = null;
  if (rawAnswer !== null && rawAnswer !== undefined) {
    if (rawAnswer === "thinking" || rawAnswer === "replied" || rawAnswer === "not_answered") answer = rawAnswer;
    else throw new Error("stored waiter answer is malformed");
  }
  const reason = nullableTextCol(row, "waiter_answer_reason");
  const rawRev = row["waiter_rev"];
  const rev = rawRev === null || rawRev === undefined ? 0 : intCol(row, "waiter_rev");
  return waiterLabelOf(rawStatus, answer, reason, rev);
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
      const waiterColumns = new Set(
        this.db
          .prepare("PRAGMA table_info(waiter_delivery)")
          .all()
          .map((column) => column["name"]),
      );
      if (!waiterColumns.has("answer")) {
        this.db.exec(
          "ALTER TABLE waiter_delivery ADD COLUMN answer TEXT CHECK (answer IN ('thinking','replied','not_answered'))",
        );
      }
      if (!waiterColumns.has("answer_reason")) {
        this.db.exec("ALTER TABLE waiter_delivery ADD COLUMN answer_reason TEXT");
      }
      if (!waiterColumns.has("waiter_rev")) {
        this.db.exec("ALTER TABLE waiter_delivery ADD COLUMN waiter_rev INTEGER NOT NULL DEFAULT 0");
      }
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
        "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status, w.answer AS waiter_answer, w.answer_reason AS waiter_answer_reason, w.waiter_rev AS waiter_rev FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.card_id = ? AND m.id = ?",
      )
      .get(cardId, entryId);
    if (row === undefined) return null;
    return entryFromRow(row);
  }

  getEntryByOrderSlip(cardId: CardId, authorId: UserId, orderSlip: string): ChatEntry | null {
    const row = this.db
      .prepare(
        "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status, w.answer AS waiter_answer, w.answer_reason AS waiter_answer_reason, w.waiter_rev AS waiter_rev FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.card_id = ? AND m.author_id = ? AND m.order_slip = ?",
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
            "INSERT INTO messages (id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, order_slip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, NULL AS waiter_status, NULL AS waiter_answer, NULL AS waiter_answer_reason, NULL AS waiter_rev",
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
        if (entry.mentionsWaiter) savedEntry.waiter = waiterLabelOf("pending", null, null, 0);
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
          "SELECT m.id, m.card_id, m.seq, m.parent_id, m.author_id, m.author_login, m.text, m.mentions_waiter, m.created_at, w.status AS waiter_status, w.answer AS waiter_answer, w.answer_reason AS waiter_answer_reason, w.waiter_rev AS waiter_rev FROM messages m LEFT JOIN waiter_delivery w ON w.entry_id = m.id WHERE m.id = ?",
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
      .prepare(
        "UPDATE waiter_delivery SET status = 'delivered', delivered_at = ?, waiter_rev = waiter_rev + 1 WHERE entry_id = ?",
      )
      .run(at.toISOString(), entryKey);
  }

  recordFailure(entryKey: string, attempts: number, dueAt: Date): void {
    this.db
      .prepare("UPDATE waiter_delivery SET attempts = ?, due_at = ?, waiter_rev = waiter_rev + 1 WHERE entry_id = ?")
      .run(attempts, dueAt.toISOString(), entryKey);
  }

  requeue(entryKey: string, now: Date): "requeued" | "not-retryable" {
    const update = this.db
      .prepare(
        "UPDATE waiter_delivery SET status = 'pending', attempts = 0, due_at = ?, waiter_rev = waiter_rev + 1 WHERE entry_id = ? AND status = 'failed'",
      )
      .run(now.toISOString(), entryKey);
    return update.changes === 1 ? "requeued" : "not-retryable";
  }

  markFailed(entryKey: string): void {
    this.db
      .prepare("UPDATE waiter_delivery SET status = 'failed', waiter_rev = waiter_rev + 1 WHERE entry_id = ?")
      .run(entryKey);
  }

  setAnswer(entryKey: string, answer: "thinking" | "replied" | "not_answered" | null, reason: string | null): number {
    const storedReason = answer === "not_answered" ? reason : null;
    const row = this.db
      .prepare(
        "UPDATE waiter_delivery SET answer = ?, answer_reason = ?, waiter_rev = waiter_rev + 1 WHERE entry_id = ? RETURNING waiter_rev",
      )
      .get(answer, storedReason, entryKey);
    return row === undefined ? 0 : intCol(row, "waiter_rev");
  }

  waiterLabel(entryKey: string): WaiterLabel | null {
    const row = this.db
      .prepare(
        "SELECT status AS waiter_status, answer AS waiter_answer, answer_reason AS waiter_answer_reason, waiter_rev AS waiter_rev FROM waiter_delivery WHERE entry_id = ?",
      )
      .get(entryKey);
    return row === undefined ? null : waiterFromRow(row);
  }

  public readEntriesBefore(cardId: CardId, beforeSeq: number, limit: number): ChatEntry[] {
    return this.entriesWhere("m.card_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?", [cardId, beforeSeq, limit]);
  }

  public searchEntries(cardId: CardId, query: string, limit: number): ChatEntry[] {
    return this.entriesWhere("m.card_id = ? AND instr(lower(m.text), lower(?)) > 0 ORDER BY m.seq DESC LIMIT ?", [
      cardId,
      query,
      limit,
    ]);
  }

  listEntriesAfter(cardId: CardId, afterSeq: number): ChatEntry[] {
    return this.entriesWhere("m.card_id = ? AND m.seq > ? ORDER BY m.seq ASC", [cardId, afterSeq]);
  }

  private entriesWhere(clause: string, parameters: readonly (string | number)[]): ChatEntry[] {
    const rows = this.db.prepare(`${ENTRY_SELECT}${clause}`).all(...parameters);
    return rows.map((row) => entryFromRow(row));
  }
}
