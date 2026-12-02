import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import type { Viewer } from "../../identities/index.ts";
import { SqliteChatStore } from "../adapters.ts";
import { ChatService, isChatEntryId } from "../index.ts";

const owner: Viewer = { user: { id: userIdFromGithub(1), githubId: 1, login: "owner" }, isOwner: true };
const alice: Viewer = { user: { id: userIdFromGithub(2), githubId: 2, login: "alice" }, isOwner: false };
const clock = { now: (): Date => new Date(1_700_000_000_000) };
const send = { text: "@waiter original", replyToId: null, orderSlip: "abcdefgh" };
let home: string;
let cards: SqliteCardStore;
let store: SqliteChatStore;
let cardService: CardService;
let chat: ChatService;
const onWaiterLetter = vi.fn();

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tkitchen-order-slip-"));
  const path = join(home, "board.db");
  cards = new SqliteCardStore(path);
  store = new SqliteChatStore(path);
  let next = 0;
  const ids = { next: () => "00000000-0000-4000-8000-" + String(++next).padStart(12, "0") };
  onWaiterLetter.mockClear();
  cardService = new CardService({ store: cards, clock, ids });
  chat = new ChatService({ store, cards, clock, ids, onWaiterLetter });
});

afterEach(async () => {
  store.close();
  cards.close();
  await rm(home, { recursive: true, force: true });
});

function createCard(title: string) {
  const created = cardService.createCard(owner, { title });
  if (!created.ok) throw new Error(created.reason);
  return created.card.id;
}

it("slip is unique per card and author", () => {
  const firstCardId = createCard("C1");
  const secondCardId = createCard("C2");
  const invited = cardService.getOrCreateInvite(owner, { cardId: firstCardId });
  if (!invited.ok) throw new Error(invited.reason);
  expect(cardService.redeemInvite(alice, { token: invited.invite.token }).ok).toBe(true);
  for (const { viewer, cardId } of [
    { viewer: owner, cardId: firstCardId },
    { viewer: alice, cardId: firstCardId },
    { viewer: owner, cardId: secondCardId },
  ]) {
    expect(chat.postEntry(viewer, { ...send, cardId })).toMatchObject({ ok: true, repeated: false });
  }
  expect(store.listEntriesAfter(firstCardId, 0).map((entry) => entry.authorId)).toEqual([owner.user.id, alice.user.id]);
  expect(store.listEntriesAfter(secondCardId, 0).map((entry) => entry.authorId)).toEqual([owner.user.id]);
});

it("returns the original entry before validating changed text or resolving a reply", () => {
  const cardId = createCard("C1");
  const first = chat.postEntry(owner, { ...send, cardId });
  if (!first.ok) throw new Error(first.reason);
  const missing = "missing-entry";
  if (!isChatEntryId(missing)) throw new Error("bad test entry id");
  expect(chat.postEntry(owner, { ...send, cardId, text: " ", replyToId: missing })).toEqual({
    ok: true,
    entry: first.entry,
    repeated: true,
  });
  expect(store.listEntriesAfter(cardId, 0)).toEqual([first.entry]);
  expect(onWaiterLetter).toHaveBeenCalledTimes(1);
});

it("returns the winning entry when the unique index rejects a racing append", () => {
  const cardId = createCard("C1");
  const first = chat.postEntry(owner, { ...send, cardId });
  if (!first.ok) throw new Error(first.reason);
  vi.spyOn(store, "getEntryByOrderSlip").mockReturnValueOnce(null);
  expect(chat.postEntry(owner, { ...send, cardId, text: "@waiter different" })).toEqual({
    ok: true,
    entry: first.entry,
    repeated: true,
  });
  expect(store.listEntriesAfter(cardId, 0)).toEqual([first.entry]);
  expect(store.dueLetters(clock.now())).toHaveLength(1);
  expect(onWaiterLetter).toHaveBeenCalledTimes(1);
});

it("propagates a unique conflict on the entry id instead of treating it as a repeat", () => {
  const cardId = createCard("C1");
  const constantIds = { next: () => "same-entry-id" };
  const service = new ChatService({ store, cards, clock, ids: constantIds, onWaiterLetter });
  expect(service.postEntry(owner, { ...send, cardId }).ok).toBe(true);
  expect(() => service.postEntry(owner, { ...send, cardId, orderSlip: "different-slip" })).toThrow("messages.id");
  expect(store.listEntriesAfter(cardId, 0)).toHaveLength(1);
  expect(onWaiterLetter).toHaveBeenCalledTimes(1);
});
