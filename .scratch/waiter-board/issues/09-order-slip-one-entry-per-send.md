---
repo: F:/MyWork/tkitchen
slice: 2
parent_tickets: [02-waiter-reaches-the-owner]
covers_decisions: [D20, D29]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 2
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen`

## What to build

One Send is one Chat entry, however many times the browser POSTs it: the web composer writes an **Order slip** when a message is started, the POST carries it, and a repeat with the same slip returns the saved entry and writes nothing (no second letter, so no second Waiter ping). An existing slice-1 `board.db` upgrades in place. Covers **D20**, **D29**, **INV-008**.

Write the INV-008 oracle first and see it fail (red).

## Implementation map

### Accepted decisions (carry verbatim)

- **D20**: the composer makes a random Order slip when a message is started; `POST /v1/cards/:id/messages` carries `{ text, parentId?, orderSlip }`; `ChatService.postEntry` stores it unique per `(card, author, orderSlip)` and, on a repeat, returns the saved entry and writes nothing (no second letter). Waiter ping id stays `sha256("board-waiter" \0 cardId \0 entryId)`.
- **D26**: the term is **Order slip** (`CONTEXT.md`), field `orderSlip`, column `order_slip`. Avoid "send key", "idempotency key" (lint `design/context-terms`).
- **D29**: an existing slice-1 `board.db` upgrades in place: an idempotent step adds `order_slip TEXT` to `messages` (old rows NULL) with a unique index on `(card_id, author_id, order_slip)` where not NULL; no data is dropped.

### Contracts (accepted input surface: exactly this)

- `POST /v1/cards/:id/messages` body `{ text: string, parentId?: string | null, orderSlip: string }`.
  - `orderSlip` missing, not a string, or not `/^[A-Za-z0-9_-]{8,64}$/` → `400 { ok: false, error: "invalid orderSlip" }`, nothing written.
  - First time for `(card, author, orderSlip)` → `201 { ok: true, message }` as today (with letter when `@waiter`, broadcast `message_created`).
  - Seen before → `200 { ok: true, message }` with the saved entry, whatever the new `text`/`parentId`; no row, no letter, no broadcast, no `onWaiterLetter` call.
  - Access rules unchanged and checked first (403 non-member, 404 archived).
- `ChatService.postEntry(viewer, { cardId, text, replyToId, orderSlip })` → `PostChatOutcome` adds `{ ok: true; entry; repeated: boolean }`. `ChatStore` gains `getEntryByOrderSlip(cardId, authorId, orderSlip): ChatEntry | null`; `NewChatEntry` gains `orderSlip: string`. The unique index is the final guard: a race that hits it returns the saved entry as a repeat.
- Upgrade in `SqliteChatStore` constructor: if `PRAGMA table_info(messages)` lacks `order_slip`, `ALTER TABLE messages ADD COLUMN order_slip TEXT`; then `CREATE UNIQUE INDEX IF NOT EXISTS messages_order_slip ON messages(card_id, author_id, order_slip) WHERE order_slip IS NOT NULL`. Safe to run on every open.
- Web: `postChatEntry({ cardId, text, replyToId, orderSlip })` (`src/lib/board-api.ts:169`) sends `orderSlip`. The composer (`src/app.tsx` around `:306`, `src/components/card-chat-panel.tsx`) makes a new slip (`crypto.randomUUID()` with dashes kept, or 22+ url-safe chars) when the draft starts, keeps it across a failed send, and makes a fresh one only after a successful send.

### Callers of changed symbols

- `ChatService.postEntry`: `modules/board-http/lib/adapters/chat-routes.ts:147` — **required edit** (parse + pass `orderSlip`, 200 vs 201, no broadcast on repeat); `sim/runner/board-runner.ts:427,542` — **required edit** (pass a slip per post; slice-1 DST behavior otherwise unchanged).
- `ChatStore` implementers: `SqliteChatStore` — **required edit**; `sim/doubles/sim-board-stores.ts` in-memory store — **required edit** (same lookup).
- `postChatEntry`: `src/app.tsx:306` — **required edit**. `modules/board-http/tests/*` and `web-e2e.test.ts` POST helpers — **required edit** (send a slip).
- `wireChatEntry` (`chat-routes.ts:46`) — **unchanged**: `orderSlip` is not sent back on the wire.

### DST (extends `sim/waiter.sim.ts` from issue 08)

- Fault: "reply lost; browser POSTs again with the same Order slip" (model action `browserResendsPost`), any number of times, including after a crash.
- Oracle INV-008: per Order slip, `SELECT count(*) FROM messages WHERE card_id=? AND author_id=? AND order_slip=?` ≤ 1; INV-005 still holds (one Waiter ping per Send).

### Mechanics left to implementer

Slip generation helper name and placement in `src/`, test names.

## Acceptance criteria

- [ ] A repeated POST with the same Order slip returns the first entry and writes nothing
  - Run: `npx vitest run modules/board-http/tests/live-chat.test.ts`
  - Test: `planned` → `live-chat.test.ts` → `same Order slip returns the saved entry without a second row, letter, or frame`
  - Expected: first POST `201`, second POST (same slip, different text) `200` with the first entry's `id` and text; `messages` has 1 row; `waiter_delivery` has 1 row; members' streams got 1 `message_created`.
  - Fails when: the second POST makes a row, a letter, or a frame.

- [ ] A missing or malformed Order slip is rejected with nothing written
  - Run: `npx vitest run modules/board-http/tests/live-chat.test.ts`
  - Test: `planned` → `live-chat.test.ts` → `orderSlip is required and validated`
  - Expected: no `orderSlip` → `400 invalid orderSlip`; `"short"` → `400`; `"bad slip!"` → `400`; `messages` row count unchanged in each case.
  - Fails when: any of the three saves a row.

- [ ] The same slip from a different author, or on a different card, is a new Send
  - Run: `npx vitest run modules/chat/tests/`
  - Test: `planned` → `modules/chat/tests/order-slip.test.ts` → `slip is unique per card and author`
  - Expected: owner and Alice using slip `abcdefgh` on card C1 → 2 entries; owner using it on C1 and C2 → 2 entries.
  - Fails when: the uniqueness ignores author or card.

- [ ] A slice-1 `board.db` upgrades in place and keeps its chat
  - Run: `npx vitest run modules/chat/tests/`
  - Test: `planned` → `modules/chat/tests/upgrade.test.ts` → `slice-1 board.db gains order_slip and waiter_delivery without losing rows`
  - Fixture: a `board.db` built with the slice-1 DDL (copy the `messages` CREATE from `4a9c21c`'s `sqlite-store.ts`) holding 3 messages.
  - Expected: after opening with `SqliteChatStore`: the 3 messages read back unchanged with `order_slip` NULL; `waiter_delivery` exists; a new `@waiter` post with a slip works; opening a second time is a no-op.
  - Fails when: the upgrade drops or rewrites rows, or fails on the second open.

- [ ] The web client sends one slip per Send and reuses it on a retry after a failed send
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: `planned` → `web-e2e.test.ts` → `composer reuses its Order slip after a failed send`
  - Expected: with the first POST response dropped (route interception), clicking Send again posts the same `orderSlip`; the card shows the message once; the next message uses a new slip.
  - Fails when: the composer makes a new slip per click.

- [ ] DST: repeated-POST seeds hold INV-008 (and INV-005)
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Expected: 0 violations; with a test-only switch that ignores the slip, INV-008 fails within the 300 seeds; the sim temp root is empty afterwards.
  - Fails when: a repeated POST makes a second entry on any seed.

- [ ] The repo gate stays green
  - Run: `npm run verify` (LF worktree)
  - Expected: passes; slice-1 DST (`sim/board.sim.ts`) still passes.

## Blocked by

- Local: `08-waiter-mailbox-delivers-one-ping.md` — provides the `waiter_delivery` letter written in `appendEntry` and the `sim/waiter.sim.ts` harness. Consumer: the repeat path must skip `appendEntry` (no letter) and the harness gains `browserResendsPost`. Proof: the first AC counts `waiter_delivery` rows; the DST AC runs in the issue-08 harness.


## Independent QA

- Verdict: pass at `c2aec769cb0e41d766fe4be1fbda62cbac2c7f9a`. All seven acceptance criteria verified.
- The real CLI duplicate probe failed on the parent and passed at the reviewed commit, including after board restart. The focused Chromium, HTTP and SQLite checks, 300 waiter DST seeds, and all nine gate replays passed.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q09-c2aec76/evidence.md`.
