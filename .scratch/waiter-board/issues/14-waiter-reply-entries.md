---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D36, D48]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

The waiter can write on a card. A **Waiter reply** (`CONTEXT.md`) is an ordinary Chat entry by the author `waiter`. It is saved once per fixed id, never has a mailbox letter, and goes out live to the card's members through the same publisher as a person's post. It is refused on an archived card. Covers **D36**, the `postWaiterEntry` part of **D48**, and **INV-013** (a waiter-authored Chat entry never has a mailbox letter).

## Implementation map

### Accepted decisions (carry verbatim)

- **D36**: the waiter is a Chat entry author.
  - Types: `ChatAuthorId = UserId | "waiter"` with a guard `isChatAuthorId`. Rows store `author_id = 'waiter'` and `author_login = 'waiter'`. `entryFromRow` accepts it, while `letterFromRow` still requires a `UserId` (letters come from people).
  - Write path: a new store operation `appendWaiterEntry({ id, cardId, replyToId, text }) → { entry, inserted }` writes no Order slip and never a letter (`mentions_waiter = 0` always, so the waiter never pings itself). A new `ChatService.postWaiterEntry` resolves `replyToId` by the one-level rule.
  - Live updates: the wire encoder `wireChatEntry` moves out of `chat-routes.ts` into the chat module (exported). The composition root builds one `publishChatEntry(entry)` that broadcasts `message_created` to the card's current members. `BoardServerOptions` gains `publishChatEntry`, and `server.ts` passes it to `routeChat`, so a user post and a waiter reply fan out the same way.
- **D48** (this part): `postWaiterEntry` refuses an archived card.

### Contracts (ledger "Slice 3 cut", carry verbatim)

- `modules/chat/lib/contract.ts`:
  - `export type ChatAuthorId = UserId | "waiter"`
  - `export function isChatAuthorId(value: string): value is ChatAuthorId` (`isUserId(value) || value === "waiter"`)
  - `ChatEntry.authorId: ChatAuthorId`
- `ChatStore.appendWaiterEntry(input: { id: ChatEntryId; cardId: CardId; replyToId: ChatEntryId | null; text: string; createdAt: string }): { entry: ChatEntry; inserted: boolean }`:
  - one transaction, `INSERT OR IGNORE` on `messages.id`, next `seq` for the card;
  - `author_id = author_login = 'waiter'`, `order_slip = NULL`, `mentions_waiter = 0`, **no** `waiter_delivery` row;
  - when the id already exists, it returns the saved entry with `inserted: false`.
- `ChatService.postWaiterEntry(input: { id: ChatEntryId; cardId: CardId; replyToId: ChatEntryId | null; text: string }): { ok: true; entry: ChatEntry; inserted: boolean } | { ok: false; reason: "not-found" | "archived" | "invalid-reply-target" }`:
  - no card → `not-found`;
  - `archivedAt !== null` → `archived`;
  - `replyToId` not on the card → `invalid-reply-target`;
  - otherwise the reply target resolves to `referenced.replyToId ?? referenced.id`, and `createdAt` comes from the service clock.

  It does not call `onWaiterLetter`, and never calls `parseMentionsWaiter`.
- `modules/chat/lib/wire.ts`: `export function wireChatEntry(entry: ChatEntry): Record<string, unknown>`. This is today's body from `chat-routes.ts:61-73`, unchanged in this issue (issue 15 changes the `waiter` field). It is exported from `modules/chat/index.ts`.
- `modules/board-http/lib/contract.ts`: `BoardServerOptions.publishChatEntry?: ((entry: ChatEntry) => void) | undefined`. `server.ts` passes it to `routeChat`. In `postChatEntry`, `routeChat` calls `publishChatEntry?.(entry)` in place of `live?.broadcast(cards.listMemberIds(cardId), "message_created", …)`.
- `run.ts`: when chat is configured, it builds `publishChatEntry = (entry) => live.broadcast(cards.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) })` and passes it to `startBoardServer`. This same function is what issue 17 hands to the judge's `JudgeReplies`. Here, the cli exposes it to tests through the composition function `runBoard` uses (mechanics: export a builder from `modules/cli/adapters.ts`, or test via the route).
- Browser: `modules/chat/web.ts` keeps `authorId: string`. `src/app.tsx:189-192` records `loginByUserId` and member ids from `message_created`. **Required edit**: skip the member bookkeeping when `authorId === "waiter"` (`isCardMemberId` must be false for `"waiter"`; check `src/lib/board-state.ts`). The entry still shows, with its `authorLogin` `waiter` (the badge comes in issue 18).

### Callers of changed symbols (from `git grep`, Base `ab279b0`)

- `ChatEntry.authorId` (type widens):
  - `modules/chat/lib/adapters/sqlite-store.ts:50-75` `entryFromRow` is a **required edit** (accept `isChatAuthorId`).
  - `sqlite-store.ts:77-99` `letterFromRow` stays **unchanged** (still `isUserId`).
  - `sqlite-store.ts:150-155,175` `getEntryByOrderSlip` and `appendEntry` stay **unchanged** (they take a `UserId`).
  - `modules/chat/lib/service.ts:82-110` stays **unchanged** (a person's post).
  - `modules/waiter/lib/ping.ts:17` stays **unchanged** (`WaiterLetter.authorId` stays `UserId`).
  - `sim/doubles/sim-board-stores.ts:225-228` and `sim/faults/kitchen-faults.ts:50-85` are **required edits**, implementing `appendWaiterEntry` (the in-memory double; the `SecondTxChatStore` wrapper delegates).
  - `src/app.tsx:104,189-192` are **required edits** (as above).
- `wireChatEntry`: `chat-routes.ts:132,165,179,189` are **required edits** (import from chat). `sim/runner/waiter-runner.ts:316` stays **unchanged** (its own projection).
- `routeChat(`: `modules/board-http/lib/adapters/server.ts:62` is a **required edit** (pass `publishChatEntry`).
- `startBoardServer` callers: `run.ts` is a **required edit**. `modules/board-http/tests/*` stay **unchanged**, except the new test below and tests that assert `message_created`: these pass `publishChatEntry` built the same way. Find them with `git grep -n "message_created" modules/board-http/tests`.

### Mechanics left to implementer

The helper names and how tests reach the cli composition.

## Acceptance criteria

- [x] A waiter entry round-trips through `board.db` with no letter (INV-013)
  - Run: `npx vitest run modules/chat/tests/`
  - Test: `planned` → `waiter-reply.test.ts` → `appendWaiterEntry saves a waiter entry with no letter`
  - Expected: after `appendWaiterEntry({ id: "wr000000000000000000000000000001", cardId, replyToId: ping.id, text: "@waiter here is the answer" })`, all of the following hold:
    - `listEntriesAfter` returns it with `authorId: "waiter"`, `authorLogin: "waiter"`, `mentionsWaiter: false`, `waiter: null`;
    - `SELECT count(*) FROM waiter_delivery WHERE entry_id = ?` is 0, even though the text contains `@waiter`;
    - `order_slip IS NULL`.
  - Fails when: the waiter entry goes through `appendEntry` or `parseMentionsWaiter`, or a letter is written.
- [x] The same reply id saves once
  - Test: `planned` → `waiter-reply.test.ts` → `appendWaiterEntry is idempotent on id`
  - Expected: the first call returns `inserted: true`. A second call with the same id and different text returns `inserted: false` with the first text. The card has one row and the `seq` count is unchanged.
  - Fails when: a second row or a second `seq` appears.
- [x] `postWaiterEntry` applies the one-level rule and refuses an archived card with no write
  - Test: `planned` → `waiter-reply.test.ts` → `postWaiterEntry resolves the root and refuses archived`
  - Expected:
    - A reply to a ping that is itself a reply lands with `replyToId` = the root's id.
    - On an archived card it returns `{ ok: false, reason: "archived" }`, and the `messages` row count is unchanged.
    - An unknown `replyToId` gives `invalid-reply-target`, with no row.
  - Fails when: an archived card gets a row, or the reply nests two levels.
- [x] A waiter reply reaches members live through the same publisher as a person's post
  - Run: `npx vitest run modules/board-http/tests/`
  - Test: `planned` → `waiter-reply-live.test.ts` → `publishChatEntry fans out user posts and waiter replies`
  - Expected:
    - With a real `startBoardServer` given a `publishChatEntry` spy that wraps the real `InMemoryLiveHub` broadcast, a member's POST produces exactly one `message_created` through the spy.
    - Calling `postWaiterEntry` and then `publishChatEntry` with the result gives a member's open `/v1/stream` a `message_created` frame whose `message.authorId` is `"waiter"`.
    - A non-member's stream gets nothing.
  - Fails when: `routeChat` still broadcasts on its own (two frames), or `publishChatEntry` is not passed through `server.ts`.
- [x] The browser shows a waiter entry and does not treat `waiter` as a member
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: existing `web-e2e.test.ts` → add `waiter reply appears and is not a member`
  - Expected: after a waiter entry is published, the card chat shows its text with the author `waiter`, and the member list for the card is unchanged.
  - Fails when: `waiter` is added to the member list or the entry is dropped by the parser.
- [x] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes, and `chat` does not import `judge`.

## Blocked by

None - can start immediately.

## Independent QA (qa14)

- Verdict: pass at `5865260a4373dc54fbe5e194a61c8e86ed76d48a`.
- All acceptance criteria passed. Standalone `npm run verify` passed on its second run after a seams-test timeout; all required tstack checks were recorded green.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-14-qa14/review.md`. The supplemental 2,000-seed mailbox sweep was inconclusive; the required 300-seed run and all mailbox trace checks passed.
