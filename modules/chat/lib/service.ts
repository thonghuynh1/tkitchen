import type { CardId } from "../../cards/index.ts";
import type { Viewer } from "../../identities/index.ts";
import type { Clock, Ids } from "../../platform/index.ts";
import { isChatEntryId, OrderSlipConflict } from "./contract.ts";
import type { ChatCardAccess, ChatEntry, ChatEntryId, ChatStore } from "./contract.ts";
import type { WaiterLabel, WaiterMailbox } from "../../waiter/index.ts";
import { parseMentionsWaiter } from "./waiter-mention.ts";

export interface ChatServiceDeps {
  store: ChatStore;
  cards: ChatCardAccess;
  clock: Clock;
  ids: Ids;
  onWaiterLetter?: () => void;
  mailbox?: WaiterMailbox;
}

export type ListChatOutcome = { ok: true; entries: ChatEntry[] } | { ok: false; reason: "not-found" | "forbidden" };

export type RetryWaiterOutcome = { ok: true } | { ok: false; reason: "not-found" | "forbidden" | "not-retryable" };

export type PostWaiterOutcome =
  | { ok: true; entry: ChatEntry; inserted: boolean }
  | { ok: false; reason: "not-found" | "archived" | "invalid-reply-target" };

export type PostChatOutcome =
  | { ok: true; entry: ChatEntry; repeated: boolean }
  | { ok: false; reason: "not-found" | "forbidden" | "empty-text" | "invalid-reply-target" };

export class ChatService {
  private readonly store: ChatStore;
  private readonly cards: ChatCardAccess;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly onWaiterLetter: (() => void) | undefined;
  private readonly mailbox: WaiterMailbox | undefined;

  constructor(deps: ChatServiceDeps) {
    this.store = deps.store;
    this.cards = deps.cards;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.onWaiterLetter = deps.onWaiterLetter;
    this.mailbox = deps.mailbox;
  }

  retryWaiter(
    viewer: Viewer,
    input: { cardId: CardId; entryId: string },
    onRequeued?: (label: WaiterLabel | null) => void,
  ): RetryWaiterOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access !== "ok") return { ok: false, reason: access };
    if (this.mailbox === undefined || !isChatEntryId(input.entryId)) return { ok: false, reason: "not-retryable" };
    if (this.store.getEntry(input.cardId, input.entryId) === null) return { ok: false, reason: "not-retryable" };
    if (this.mailbox.requeue(input.entryId, this.clock.now()) !== "requeued") {
      return { ok: false, reason: "not-retryable" };
    }
    try {
      onRequeued?.(this.store.waiterLabel(input.entryId));
    } finally {
      this.onWaiterLetter?.();
    }
    return { ok: true };
  }

  checkAccess(viewer: Viewer, cardId: CardId): "ok" | "not-found" | "forbidden" {
    const card = this.cards.getCard(cardId);
    if (card === null || card.archivedAt !== null) return "not-found";
    if (!viewer.isOwner && !this.cards.isMember(cardId, viewer.user.id)) return "forbidden";
    return "ok";
  }

  hasEntry(viewer: Viewer, cardId: CardId, entryId: ChatEntryId): boolean {
    return this.checkAccess(viewer, cardId) === "ok" && this.store.getEntry(cardId, entryId) !== null;
  }

  listEntries(viewer: Viewer, input: { cardId: CardId; afterSeq: number }): ListChatOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access !== "ok") return { ok: false, reason: access };
    return { ok: true, entries: this.store.listEntriesAfter(input.cardId, input.afterSeq) };
  }

  postWaiterEntry(input: {
    id: ChatEntryId;
    cardId: CardId;
    replyToId: ChatEntryId | null;
    text: string;
  }): PostWaiterOutcome {
    const card = this.cards.getCard(input.cardId);
    if (card === null) return { ok: false, reason: "not-found" };
    if (card.archivedAt !== null) return { ok: false, reason: "archived" };
    let resolvedReplyToId: ChatEntryId | null = null;
    if (input.replyToId !== null) {
      const referenced = this.store.getEntry(input.cardId, input.replyToId);
      if (referenced === null) return { ok: false, reason: "invalid-reply-target" };
      resolvedReplyToId = referenced.replyToId ?? referenced.id;
    }
    const saved = this.store.appendWaiterEntry({
      id: input.id,
      cardId: input.cardId,
      replyToId: resolvedReplyToId,
      text: input.text,
      createdAt: this.clock.now().toISOString(),
    });
    return { ok: true, entry: saved.entry, inserted: saved.inserted };
  }

  repeatedEntry(viewer: Viewer, input: { cardId: CardId; orderSlip: string }): ChatEntry | null {
    if (this.checkAccess(viewer, input.cardId) !== "ok") return null;
    return this.store.getEntryByOrderSlip(input.cardId, viewer.user.id, input.orderSlip);
  }

  postEntry(
    viewer: Viewer,
    input: { cardId: CardId; text: string; replyToId: string | null; orderSlip: string },
    onCreated?: (entry: ChatEntry) => void,
  ): PostChatOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access !== "ok") return { ok: false, reason: access };
    const { cardId, orderSlip } = input;
    const authorId = viewer.user.id;
    const saved = this.store.getEntryByOrderSlip(cardId, authorId, orderSlip);
    if (saved !== null) return { ok: true, entry: saved, repeated: true };
    if (input.text.trim() === "") return { ok: false, reason: "empty-text" };
    let resolvedReplyToId: ChatEntryId | null = null;
    if (input.replyToId !== null) {
      if (!isChatEntryId(input.replyToId)) return { ok: false, reason: "invalid-reply-target" };
      const referenced = this.store.getEntry(input.cardId, input.replyToId);
      if (referenced === null) return { ok: false, reason: "invalid-reply-target" };
      resolvedReplyToId = referenced.replyToId ?? referenced.id;
    }
    const rawId = this.ids.next();
    if (!isChatEntryId(rawId)) throw new Error("chat entry id is not well formed");
    let entry: ChatEntry;
    try {
      entry = this.store.appendEntry({
        id: rawId,
        cardId,
        orderSlip,
        replyToId: resolvedReplyToId,
        authorId,
        authorLogin: viewer.user.login,
        text: input.text,
        mentionsWaiter: parseMentionsWaiter(input.text),
        createdAt: this.clock.now().toISOString(),
      });
    } catch (error) {
      if (!(error instanceof OrderSlipConflict)) throw error;
      const winner = this.store.getEntryByOrderSlip(cardId, authorId, orderSlip);
      if (winner === null) throw error;
      return { ok: true, entry: winner, repeated: true };
    }
    try {
      onCreated?.(entry);
    } finally {
      if (entry.mentionsWaiter) this.onWaiterLetter?.();
    }
    return { ok: true, entry, repeated: false };
  }
}
