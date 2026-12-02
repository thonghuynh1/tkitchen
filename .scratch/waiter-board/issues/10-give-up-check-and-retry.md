---
repo: F:/MyWork/tkitchen
slice: 2
parent_tickets: [02-waiter-reaches-the-owner]
covers_decisions: [D23, D24]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 2
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen`

## What to build

A ping that cannot get into `kitchen.db` gives up after 5 tries — but only says "not delivered" when the kitchen really lacks it — and any card member can Retry it, which re-queues the same letter so it still makes one Waiter ping. Covers **D23**, **D24**, **INV-009**, and **PRG-002** (long-lock path).

Write the INV-009 oracle first and see it fail (red); the grill's counterexample below is its regression case.

## Implementation map

### Accepted decisions (carry verbatim)

- **D23**: the deliverer gives up after 5 failed tries with backoff (0, 1, 2, 4, 8 s, about 15 s) and marks the letter `failed`; members see "not delivered". `serve` need not run. "Received" = the kitchen has the Trigger, not that the waiter read it.
- **D24**: (A) before marking a letter `failed`, the deliverer reads `kitchen.db` for event `<id>` (WAL reads pass `serve`'s write lock); found → `delivered`. (B) a `failed` ping offers **Retry** to any card member: `POST /v1/cards/:id/messages/:entryId/waiter-retry` puts the same letter back to `pending`, `attempts = 0`, `wake()`; same entry, same Trigger id, so `INSERT OR IGNORE` keeps one Trigger.
- **INV-009**: a letter shown as not delivered has no Trigger in `kitchen.db`. Grill counterexample (regression case): post → deliverer inserts the ping → `serve` locks `kitchen.db` → board crashes before marking → restart → 5 tries hit the lock → without the read, the letter would be `failed` while the kitchen holds the ping.

### Contracts

- `Deliverer` (issue 08): on the try that makes `attempts === maxTries` (default 5) fail: `inbox.hasEvent(waiterPingId(...))` → `true`: `markDelivered` + `onChange(l, "delivered")`; `false`: `mailbox.markFailed(entryId)` + `onChange(l, "failed")`, no timer. If `hasEvent` itself throws, treat it as another failed try (`recordFailure`, timer with the last backoff) — never mark `failed` without a successful read.
- `WaiterMailbox` gains `requeue(entryId: string, now: Date): "requeued" | "not-retryable"` — only a `failed` letter changes (`status 'pending'`, `attempts 0`, `due_at = now`); any other state or no letter → `"not-retryable"`, nothing changes.
- Route `POST /v1/cards/:id/messages/:entryId/waiter-retry` in `modules/board-http/lib/adapters/chat-routes.ts` (through `ChatService.retryWaiter(viewer, { cardId, entryId })`):
  - archived or unknown card → `404 { ok:false, error:"card not found" }`; non-member non-owner → `403 { ok:false, error:"forbidden" }`;
  - unknown entry on that card, no letter, or letter not `failed` → `409 { ok:false, error:"not retryable" }`, nothing changes;
  - else → `202 { ok:true, status:"sending" }`, then `deliverer.wake()` (through the `onWaiterLetter` hook from issue 08).
- Status frames for these changes are issue 11; here `onChange` stays as wired in issue 08.

### Callers of changed symbols

- `Deliverer` failure branch — only `modules/waiter/lib/deliverer.ts` (**required edit**).
- `WaiterMailbox` implementers: `SqliteChatStore` — **required edit** (`markFailed` from issue 08 contract, `requeue`); the sim's fault wrapper — **unchanged**.
- `routeChat` (`chat-routes.ts`) — **required edit**: match the new path before the `/messages` handlers; GET on it → `405`.

### DST (extends `sim/waiter.sim.ts`)

- Faults: kitchen lock bursts that outlast 5 tries; crash between the kitchen write and the mark followed by a long lock (the regression case, as a fixed seed or a scripted scenario); member clicks Retry (model `memberRetries`), including twice and on a delivered letter.
- Oracles: INV-009 (every `failed` letter has no event row for its id); PRG-002 (once faults stop and the scheduler drains, every letter is `delivered` or `failed`); INV-005 still holds after Retry.
- Trace mode runs `maxTries = 2` to match `mailbox.mjs`'s `GIVE_UP`.

### Mechanics left to implementer

Helper names, test names.

## Acceptance criteria

- [ ] After 5 failed tries, a ping the kitchen lacks is marked failed; one it already holds is marked delivered
  - Run: `npx vitest run modules/waiter/tests/`
  - Test: `planned` → `modules/waiter/tests/deliverer.test.ts` → `gives up after 5 tries only when the kitchen lacks the ping`
  - Expected: with an inbox that throws on every insert and `hasEvent → false`: letter `failed` after exactly 5 tries at sim times 0, 1, 2, 4, 8 s and no timer pending; with `hasEvent → true`: letter `delivered`.
  - Fails when: it gives up early or late, or marks `failed` without reading.

- [ ] Regression: the grill's crash-then-lock path ends "received", not "not delivered"
  - Run: `npx vitest run modules/waiter/tests/`
  - Test: `planned` → `deliverer.test.ts` → `crash after kitchen write then long lock is delivered (INV-009 counterexample)`
  - Expected: letter `delivered`; 1 event row.
  - Fails when: the letter ends `failed`.

- [ ] Retry re-queues a failed letter and the ping lands once
  - Run: `npx vitest run modules/board-http/tests/waiter-ping.test.ts`
  - Test: `planned` → `waiter-ping.test.ts` → `retry re-queues the same letter`
  - Expected: Alice (member) POSTs waiter-retry on a `failed` letter → `202 { status: "sending" }`; after the kitchen frees, 1 `source='board'` row with the original id; letter `delivered`.
  - Fails when: Retry creates a new entry or a second ping.

- [ ] Retry is refused with nothing changed when it does not apply
  - Run: `npx vitest run modules/board-http/tests/waiter-ping.test.ts`
  - Test: `planned` → `waiter-ping.test.ts` → `retry rejections leave the letter unchanged`
  - Expected: on a `delivered` letter → `409`; on a `pending` letter → `409`; on an entry without `@waiter` → `409`; by stranger Bob → `403`; on an archived card → `404`; in each case the `waiter_delivery` row and `event` table are unchanged.
  - Fails when: any rejected call changes a row.

- [ ] DST: long-lock and Retry seeds hold INV-009, PRG-002 and INV-005
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Expected: 0 violations; with a test-only switch that skips the `hasEvent` read, INV-009 fails within the 300 seeds; the sim temp root is empty afterwards.
  - Fails when: a broken read passes every seed, or a letter stays `pending` after the drain.

- [ ] DST trace with Retry and give-up conforms to the model
  - Run: `DST_SEED=11 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-waiter.jsonl npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/mailbox.mjs --trace .scratch/waiter-board/model/dst-trace-waiter.jsonl`
  - Expected: exit 0, and the trace contains at least one `deliverFails` give-up step and one `memberRetries` step (pick a seed that does; record it in the test).
  - Fails when: the code takes a transition the model forbids.

- [ ] The repo gate stays green
  - Run: `npm run verify` (LF worktree)

## Blocked by

- Local: `08-waiter-mailbox-delivers-one-ping.md` — provides `Deliverer`, `WaiterMailbox` (incl. `markFailed` in the contract), `KitchenInbox.hasEvent` wiring, `onWaiterLetter` hook, and the DST harness. Consumer: the give-up branch and `requeue`. Proof: the route AC runs through the real `runBoard`-shaped wiring in `waiter-ping.test.ts`.

## Independent QA

- Verdict: fail at `8c91d0496a52142db232e938454834fddd85e9f9`. A real 21 s Kitchen write lock left the ping pending; it delivered after unlock without Retry. Under a continuous lock the fifth failure took 42.5 s, not about 15 s.
- The 300-seed sweep uses two tries outside trace mode, and the model trace supplies intermediate Retry states instead of observing them. All nine pinned gate checks replayed successfully. Fresh focused checks passed, and Alice's real Retry after give-up delivered the original ping exactly once. Rejected calls left all three tables unchanged.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q10-8c91d04-independent/evidence.md`.

## Independent QA re-review

- Verdict: pass at `1efeb53794dba1135ac3a64370d50b5cf5dcadca`. The same real CLI probe observed the fifth failure at 15.126 s instead of 42.538 s. A 21 s lock now leaves the letter failed with no Trigger after unlock. Member Retry delivered the original ping exactly once, and rejections left all three tables unchanged.
- All 14 focused tests passed. The five-try sweep covered give-up, Retry delivery and crash-after-insert across 300 seeds with zero violations. The observed Retry trace conformed to the model, and all nine pinned gate checks replayed successfully.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q10-rereview-1efeb53/evidence.md`.
