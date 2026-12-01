---
repo: F:/MyWork/tkitchen
slice: 2
parent_tickets: [02-waiter-reaches-the-owner]
covers_decisions: [D25, D24]
status: open
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 2
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen`

## What to build

Every member sees a ping's status on the message itself, live: `sending to waiter…` → `✓ received`, or `not delivered` with a **Retry** button. The status rides on the chat entry (POST, catch-up, `message_created`) and a new `waiter_status` frame on every change. This is the placeholder ticket 03 extends with `replied`. Covers **D25** and the web half of **D24** (the Retry button).

## Implementation map

### Accepted decisions (carry verbatim)

- **D25**: status label, not a chat line. The chat entry gains `waiter: null | { status: "sending" | "received" | "not_delivered" }` read from the mailbox letter (pending → sending, delivered → received, failed → not_delivered); `LiveFrameKind` gains `"waiter_status"` `{ cardId, entryId, status }` broadcast to card members on each change; catch-up (`GET …/messages?after=`) carries the current status. Authors stay `UserId`. Placeholder for ticket 03 (`placeholder for 03-waiter-reads-and-replies.md`): the `waiter.status` field and `waiter_status` frame; ticket 03 adds `replied` and the waiter's answer.
- **D24 (web)**: a `not_delivered` ping shows Retry to any card member; Retry calls `POST /v1/cards/:id/messages/:entryId/waiter-retry` (issue 10).

### Contracts

- `ChatEntry` (`modules/chat/lib/contract.ts:12`) gains `waiter: { status: LetterStatus } | null` (`null` when `mentionsWaiter` is false). `SqliteChatStore` reads it with a `LEFT JOIN waiter_delivery`. Wire (`wireChatEntry`, `chat-routes.ts:46`) maps it to `waiter: null | { status: "sending" | "received" | "not_delivered" }`.
- `modules/live/lib/contract.ts:4` `LiveFrameKind` adds `"waiter_status"`; `modules/live/web.ts` `LIVE_FRAME_KINDS` adds it, `parseLiveFrame` returns `{ kind: "waiter_status"; cardId; entryId; status }` (unknown status → `null`).
- Frames are sent on every letter change, to `cards.listMemberIds(cardId)` (current members only, so INV-001/INV-003 still hold):
  - delivered / failed → from the deliverer's `onChange` (issue 08 hook), wired in `run.ts` to `live.broadcast(..., "waiter_status", ...)`;
  - Retry accepted → `sending`, from the retry route after `202`;
  - a new `@waiter` entry needs no extra frame: its `message_created` already carries `waiter: { status: "sending" }`.
- `modules/chat/web.ts` `WebChatEntry` gains `waiter: { status: ... } | null`; `parseWebChatEntry` validates it.
- UI (`src/components/card-chat-panel.tsx` `EntryRow`, next to the `@waiter` badge at `:38`): `sending to waiter…` / `✓ received` / `not delivered` + `Retry` button (`aria-label="Retry waiter ping"`), using shadcn parts already in `src/components/ui/`. `src/app.tsx` handles the `waiter_status` frame (`:158` switch) by updating that entry's status; `src/lib/board-api.ts` gains `retryWaiterPing({ cardId, entryId })`.

### Callers of changed symbols

- `ChatEntry` readers: `wireChatEntry` (`chat-routes.ts:46`, used at `:116`, `:156`) — **required edit**; in-memory chat store in `sim/doubles/sim-board-stores.ts` — **required edit** (`waiter: null`, slice-1 DST unchanged); `sim/runner/board-runner.ts:549` broadcast — **unchanged** (payload gains a field).
- `LiveFrameKind`: `modules/live/lib/hub.ts:5,83` — **unchanged** (generic); `sim/doubles/sim-board-stores.ts:310` — **unchanged — ignores other kinds**; `src/app.tsx:158,204` — **required edit**.
- `parseWebChatEntry`: `src/app.tsx:159`, `modules/chat/web.ts:64,73` — follow the new field.

### DST (extends `sim/waiter.sim.ts`)

- The runner wires a `LiveHub` spy with one member stream. Oracle: after every step, the last status a member received for each entry (from `message_created` and `waiter_status`) equals the letter's status in `board.db` mapped as above, and a removed member receives none.

### Mechanics left to implementer

Label styling and copy beyond the three strings above, component split, test names.

## Acceptance criteria

- [ ] POST and catch-up carry the status; a plain message carries `null`
  - Run: `npx vitest run modules/board-http/tests/live-chat.test.ts`
  - Test: `planned` → `live-chat.test.ts` → `chat entries carry waiter status`
  - Expected: POST `@waiter …` → `message.waiter = { status: "sending" }`; after delivery, `GET ?after=0` returns it with `{ status: "received" }`; a plain message has `waiter: null`.
  - Fails when: the status is missing or stale on catch-up.

- [ ] Members get `waiter_status` frames for received, not delivered, and Retry — strangers and removed members get none
  - Run: `npx vitest run modules/board-http/tests/waiter-ping.test.ts`
  - Test: `planned` → `waiter-ping.test.ts` → `waiter_status frames reach current members only`
  - Expected: Alice's stream gets `waiter_status { status: "received" }` after delivery; with the kitchen locked past 5 tries, `{ status: "not_delivered" }`; after Retry, `{ status: "sending" }` then `{ status: "received" }`; Bob (non-member) and a member removed before the change get no frame.
  - Fails when: a frame is missing, out of order, or reaches a non-member.

- [ ] Two browsers see the label change live, and Retry works from the button
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: `planned` → `web-e2e.test.ts` → `waiter status label updates live and Retry recovers`
  - Expected: owner posts `@waiter can you look at this?`; both pages show `✓ received` without reload; with the kitchen locked past the give-up, both show `not delivered`; Alice clicks `Retry waiter ping`; after unlock both show `✓ received`; `kitchen.db` has 1 board row.
  - Fails when: a page needs a reload, or Retry makes a second ping.

- [ ] DST: frames match letter state on every seed
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Expected: 0 mismatches; with a test-only switch that drops the `failed` frame, the oracle fails within the 300 seeds; the sim temp root is empty afterwards.
  - Fails when: a member's last seen status differs from `board.db`.

- [ ] Verification journey covers W1–W7 (`.verification-skills/verify-tkitchen/features/waiter-board.md` §7)
  - Run: `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs`
  - Expected: the journey gains W-checks for one ping, repeated POST, retry, git-only notices/export, and prints `PASS` for each with `SUMMARY` 0 failures.
  - Fails when: any W-check is missing or fails.

- [ ] The repo gate stays green
  - Run: `npm run verify` (LF worktree)

## Blocked by

- Local: `09-order-slip-one-entry-per-send.md` — the web client must already send `orderSlip` for the browser tests to post. Proof: the web-e2e AC posts through the real composer.
- Local: `10-give-up-check-and-retry.md` — provides the `failed` state, the retry route, and `onChange` for give-up. Consumer: the label and the Retry button. Proof: the second and third ACs drive a real give-up and a real Retry.
