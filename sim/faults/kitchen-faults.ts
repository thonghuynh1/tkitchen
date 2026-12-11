import { DatabaseSync } from "node:sqlite";
import type { ChatEntry, ChatEntryId, ChatStore, NewChatEntry } from "../../modules/chat/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { UserId } from "../../modules/identities/index.ts";
import type { BoardTrigger } from "../../modules/triggers/index.ts";
import type { KitchenInbox, WaiterMailbox } from "../../modules/waiter/index.ts";
import { CrashError } from "./crash.ts";

export class FaultyKitchenInbox implements KitchenInbox {
  locked = false;
  crashAfterInsert = false;
  randomId = false;
  markFirstMailbox: WaiterMailbox | null = null;
  crashed = false;
  lieHasTrigger = false;
  afterInsert: (() => void) | null = null;
  private insertCount = 0;

  private readonly inner: KitchenInbox;

  constructor(inner: KitchenInbox) {
    this.inner = inner;
  }

  insertTrigger(trigger: BoardTrigger): void {
    if (this.markFirstMailbox !== null) {
      this.markFirstMailbox.markDelivered(trigger.meta.entryId, new Date());
      throw new Error("simulated crash before kitchen insert");
    }
    if (this.locked) {
      const error = new Error("database is locked");
      Object.assign(error, { errcode: 5 });
      throw error;
    }
    this.insertCount += 1;
    const outgoing: BoardTrigger = this.randomId
      ? { ...trigger, id: trigger.id + "-try-" + String(this.insertCount) }
      : trigger;
    this.inner.insertTrigger(outgoing);
    this.afterInsert?.();
    if (this.crashAfterInsert) {
      this.crashAfterInsert = false;
      this.crashed = true;
      throw new CrashError("simulated crash after kitchen write");
    }
  }

  hasTrigger(key: string): boolean {
    if (this.lieHasTrigger) return false;
    return this.inner.hasTrigger(key);
  }
}

export class SecondTxChatStore implements ChatStore {
  private readonly inner: ChatStore;
  private readonly dbPath: string;
  private readonly crash: CrashError | null;

  constructor(inner: ChatStore, dbPath: string, crash: CrashError | null) {
    this.inner = inner;
    this.dbPath = dbPath;
    this.crash = crash;
  }

  getEntry(cardId: CardId, entryId: ChatEntryId): ChatEntry | null {
    return this.inner.getEntry(cardId, entryId);
  }

  getEntryByOrderSlip(cardId: CardId, authorId: UserId, orderSlip: string): ChatEntry | null {
    return this.inner.getEntryByOrderSlip(cardId, authorId, orderSlip);
  }

  appendEntry(entry: NewChatEntry): ChatEntry {
    if (!entry.mentionsWaiter) return this.inner.appendEntry(entry);
    const saved = this.inner.appendEntry({ ...entry, mentionsWaiter: false });
    if (this.crash !== null) throw this.crash;
    const db = new DatabaseSync(this.dbPath);
    try {
      db.prepare(
        "INSERT INTO waiter_delivery (entry_id, status, attempts, due_at, delivered_at) VALUES (?, 'pending', 0, ?, NULL)",
      ).run(saved.id, saved.createdAt);
    } finally {
      db.close();
    }
    return saved;
  }

  appendWaiterEntry(input: {
    id: ChatEntryId;
    cardId: CardId;
    replyToId: ChatEntryId | null;
    text: string;
    createdAt: string;
  }): { entry: ChatEntry; inserted: boolean } {
    return this.inner.appendWaiterEntry(input);
  }

  waiterLabel(entryKey: string): ChatEntry["waiter"] {
    return this.inner.waiterLabel(entryKey);
  }

  listEntriesAfter(cardId: CardId, afterSeq: number): ChatEntry[] {
    return this.inner.listEntriesAfter(cardId, afterSeq);
  }

  public readEntriesBefore(cardId: CardId, beforeSeq: number, limit: number): ChatEntry[] {
    return this.inner.readEntriesBefore(cardId, beforeSeq, limit);
  }

  public searchEntries(cardId: CardId, query: string, limit: number): ChatEntry[] {
    return this.inner.searchEntries(cardId, query, limit);
  }
}

export function ignoreOrderSlip(inner: ChatStore): ChatStore {
  return {
    getEntry: (cardId, entryId) => inner.getEntry(cardId, entryId),
    getEntryByOrderSlip: () => null,
    appendEntry: (entry) => inner.appendEntry({ ...entry, orderSlip: entry.id }),
    appendWaiterEntry: (input) => inner.appendWaiterEntry(input),
    waiterLabel: (entryKey) => inner.waiterLabel(entryKey),
    listEntriesAfter: (cardId, afterSeq) => inner.listEntriesAfter(cardId, afterSeq),
    readEntriesBefore: (cardId, beforeSeq, limit) => inner.readEntriesBefore(cardId, beforeSeq, limit),
    searchEntries: (cardId, query, limit) => inner.searchEntries(cardId, query, limit),
  };
}
