---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D37]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

The ping's label can say more than delivery. `board.db` keeps a projection of the judge's answer (`thinking`, `replied`, `not_answered` with a reason) beside the letter, under one never-reset revision `waiter_rev`. Every label on the wire (POST, GET, `message_created`, `waiter_status`) carries `{ status, reason?, rev }`, and the browser keeps the label with the higher rev, so a stale GET can never undo a newer frame. This issue adds no judge. It gives the existing delivery labels a rev and ships the projection writer the router will use. Covers **D37** (statuses, reason, projection, rev, browser parsing).

## Implementation map

### Accepted decision (carry verbatim)

- **D37**: the ping's label grows to `sending | received | thinking | replied | not_answered` (`not_delivered` stays), with a `reason` for `not_answered`.
  - Truth and projection: the truth is `ping_answer` in `kitchen.db`. The projection in `board.db` is `waiter_delivery.answer TEXT NULL CHECK (answer IN ('thinking','replied','not_answered'))`, `answer_reason TEXT` and `waiter_rev INTEGER NOT NULL DEFAULT 0`, upgraded in place like map D29. The router writes it after each change and rebuilds it in `recoverAtStart()`.
  - Revision: `waiter_rev` is the only revision. It increases on every letter or answer change (delivery, thinking, replied, not answered, Retry, rebuild) and is never reset, so it survives Retry and restarts.
  - Wire: status = `answer ?? waiterWireStatus(status)`. GET, POST and frames carry `{ status, reason?, rev }`, and the browser keeps the higher `rev`, so a stale GET cannot undo a newer frame.
  - Web modules: `modules/chat/web.ts` (`parseWaiter`, all chat payloads), `modules/live/web.ts`, `src/app.tsx` and `src/lib/board-state.ts` learn the new statuses, reason and rev.

### Contracts (ledger "Slice 3 cut", carry verbatim)

- DDL (in `SqliteChatStore`'s constructor, inside its existing `runInTx`, added only when `PRAGMA table_info(waiter_delivery)` lacks the column, like `order_slip`):
  - `ALTER TABLE waiter_delivery ADD COLUMN answer TEXT CHECK (answer IN ('thinking','replied','not_answered'))`
  - `ALTER TABLE waiter_delivery ADD COLUMN answer_reason TEXT`
  - `ALTER TABLE waiter_delivery ADD COLUMN waiter_rev INTEGER NOT NULL DEFAULT 0`
- Every update of a `waiter_delivery` row sets `waiter_rev = waiter_rev + 1`. That covers `markDelivered`, `recordFailure`, `markFailed`, `requeue` (only when it changes the row) and `setAnswer`. The letter insert in `appendEntry` starts at 0.
- `SqliteChatStore.setAnswer(entryId: string, answer: "thinking" | "replied" | "not_answered" | null, reason: string | null): number`: one statement, returns the new `waiter_rev`. `null` clears both columns.
- `SqliteChatStore.waiterLabel(entryId: string): WaiterLabel | null`
- `type WaiterLabel = { status: "sending" | "received" | "thinking" | "replied" | "not_answered" | "not_delivered"; reason?: string; rev: number }`. It is defined in `modules/waiter/lib/status.ts` (exported from `waiter/index.ts`) beside `waiterWireStatus`, with a pure `waiterLabelOf(letterStatus, answer, reason, rev)`. `reason` is present only for `not_answered`.
- `ChatEntry.waiter: WaiterLabel | null`, which replaces `{ status: LetterStatus } | null`. `entryFromRow` builds it from the joined `waiter_delivery` columns, and `listEntriesAfter` / `getEntry` select `answer`, `answer_reason`, `waiter_rev`.
- `wireChatEntry` (`modules/chat/lib/wire.ts`, from issue 14): `waiter: entry.waiter` (already wire-shaped).
- Frame: `waiter_status { cardId, entryId, status, reason?, rev }`. Every broadcaster reads the label back with `waiterLabel(entryId)` after the write:
  - the Deliverer's `onChange` in `run.ts:170-176`;
  - the Retry route in `chat-routes.ts:226-232`.
- Browser:
  - `WebWaiterStatus` adds `thinking | replied | not_answered`.
  - `parseWaiter` returns `{ status, reason?, rev }`, and rejects a missing or non-integer `rev`.
  - `modules/live/web.ts` `waiter_status` frame parses `reason?` and `rev`.
  - `src/lib/board-state.ts` `mergeChatEntries` keeps the label with the higher `rev` (equal → keep current), replacing the `keepReceived` rule at lines 116-118.
  - The `waiter_status` handler in `src/app.tsx:166-180`, and its pending map, apply the same rule.
  - `src/components/card-chat-panel.tsx` shows plain text for the new statuses: `thinking…`, `replied`, `not answered · <reason>` with the existing Retry button. Styling comes in issue 18.

### Callers of changed symbols (from `git grep`, Base `ab279b0`)

- `ChatEntry.waiter`:
  - `sqlite-store.ts:44-48` (`waiterFromRow`) and `entryFromRow` are **required edits**.
  - `wire.ts` is a **required edit**.
  - `sim/doubles/sim-board-stores.ts` is a **required edit** (rev 0 labels).
  - `sim/runner/waiter-runner.ts:219,316` is a **required edit**: it projects `waiterLabelOf(...)`. Its oracles still compare status.
- `waiterWireStatus`:
  - `run.ts:175` is a **required edit** (read back `waiterLabel`).
  - `modules/board-http/tests/waiter-ping.test.ts:146` and `web-e2e.test.ts:437` are **required edits** (their own `onChange` broadcasts the label read back).
  - `sim/runner/waiter-runner.ts:14,219,316` is a **required edit**.
- `parseWaiter` / `parseWebChatEntry`: `modules/chat/web.ts:28-68` is a **required edit**.
- `parseLiveFrame`: `modules/live/web.ts:58-64` is a **required edit**.
- `mergeChatEntries`: `src/lib/board-state.ts:112-121` is a **required edit**.
- The `.scratch/waiter-board/evidence/slice-2-probes/p3-stale-get.probe.test.ts` fixture stays **unchanged** (evidence, not run).

### Mechanics left to implementer

Label copy and test names.

## Acceptance criteria

- [x] A slice-2 `board.db` gains the three columns in place and keeps its letters
  - Run: `npx vitest run modules/chat/tests/`
  - Test: `planned` → `waiter-label.test.ts` → `upgrades a slice-2 board.db in place`
  - Expected: a fixture made with today's DDL (one `delivered` letter, one `failed`) opens with `answer`, `answer_reason`, `waiter_rev` present. Both letters keep their status, and `waiterLabel` gives `received` rev 0 and `not_delivered` rev 0.
  - Fails when: the columns are only added to a fresh file, or rows change.
- [x] Every letter and answer change raises `waiter_rev`; the answer wins over the letter status
  - Test: `planned` → `waiter-label.test.ts` → `rev rises on every change and never resets`
  - Expected: post `@waiter` → rev 0 `sending`. Then:
    - `markDelivered` → 1 `received`;
    - `setAnswer("thinking")` → 2 `thinking`;
    - `setAnswer("not_answered", "waiter error")` → 3 `not_answered` with that reason;
    - `setAnswer(null)` → 4 `received` with no reason;
    - `setAnswer("replied")` → 5 `replied`.

    Reopening the store keeps rev 5.
  - Fails when: any step keeps the same rev, or rev resets on reopen or on clear.
- [x] Every wire carries `{ status, reason?, rev }`
  - Run: `npx vitest run modules/board-http/tests/`
  - Test: `planned` → `waiter-label-wire.test.ts` → `POST, GET, message_created and waiter_status carry the label`
  - Expected: POST `@waiter` returns `waiter: { status: "sending", rev: 0 }`. After delivery, the stream frame is `waiter_status { status: "received", rev: 1 }`, and GET `?after=0` shows the same. After `setAnswer("not_answered", "waiter error")` plus a broadcast, the frame has `reason: "waiter error"`, `rev: 2`.
  - Fails when: any wire lacks `rev`, or a frame's rev differs from the stored one.
- [x] A stale GET cannot undo a newer frame (browser)
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: existing `web-e2e.test.ts` → add `stale GET after a newer waiter frame keeps the newer label`
  - Expected: the page shows `replied` after a rev 3 frame. A delayed GET response carrying the same entry at rev 2 `thinking` leaves the label `replied`. A rev 4 `not_answered` frame then shows `not answered · <reason>`.
  - Fails when: the browser keeps the last-arrived label, or the old `keepReceived` rule decides.
- [x] Unit: the merge rule
  - Run: `npx vitest run src/`
  - Test: `planned` → `src/lib/board-state.test.ts` → `mergeChatEntries keeps the higher waiter rev`
  - Expected: merging (rev 3 `replied`) with an incoming (rev 2 `thinking`) keeps `replied`; with an incoming rev 4 it takes the new one; at equal rev it keeps the current one.
  - Fails when: equal or lower rev replaces the current label.
- [x] Slice 2 DST still holds
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Expected: 300 seeds, 0 violations, and the sim temp root is empty.
  - Fails when: the rev changes alter delivery behaviour.
- [x] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes.

## Blocked by

- Local: `14-waiter-reply-entries.md`. It moves `wireChatEntry` into `modules/chat/lib/wire.ts`. Consumer: this issue edits that function's `waiter` field. Proof: `waiter-label-wire.test.ts` goes through the real routes that call the moved `wireChatEntry`.

## Comments

- Independent QA: `verdict: pass` for `7361e52d7c61b275c638f16af2d86fd7636d39eb`. All acceptance criteria passed, including the standalone `npm run verify`, the 300-seed waiter sweep with zero violations and no residual sim folders, the formal checks, and real CLI delivery. Evidence: `C:/Hackathon/tkitchen/.verification-evidence/qa15-7361e52/review.md`.
