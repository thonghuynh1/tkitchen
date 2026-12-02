# Issue 08 — Waiter mailbox delivers one ping (engineer i08)

Worktree: `C:/GitRepos/worktrees/tkitchen/feature--waiter-slice-2`, branch `feature/waiter-slice-2`, base `ed44c00` (issue 07).

## Goal

A member posts a Chat entry that says `@waiter`; the entry and its Waiter mailbox letter are saved in one `board.db` transaction; the board's deliverer writes exactly one Waiter ping into `kitchen.db` and marks the letter delivered, across board crashes, with or without `tkitchen serve` running.

## What was built

- New module `modules/waiter/` (pure lib only): `WaiterLetter`/`WaiterMailbox`/`KitchenInbox`, `waiterPingId` = sha256("board-waiter\0" + cardId + "\0" + entry) hex, `waiterPing()` returning a settled `BoardTrigger`, and `Deliverer` (coalesced `wake()`, per-letter insert-then-mark, failure records attempts and arms one Scheduler retry at `due_at` with backoff 1000/2000/4000/8000, last backoff repeating).
- `SqliteChatStore` owns `waiter_delivery` DDL (`CREATE TABLE IF NOT EXISTS`) and inserts the pending letter inside `appendEntry`'s transaction; it implements `WaiterMailbox` (`dueLetters`, `markDelivered`, `recordFailure`, `markFailed`). `ChatServiceDeps.onWaiterLetter` fires after a successful `@waiter` append.
- Wiring in `modules/cli/lib/adapters/run.ts`: `boardChat()` opens `KitchenStore` at the same `kitchen.db` path `serve` uses, builds the Deliverer, passes `onWaiterLetter`, calls `wake()` once after board start, and closes the kitchen store on shutdown. Root `index.ts` exports the waiter module; `docs/MODULES.md` lists it.
- DST harness: `sim/runner/waiter-runner.ts`, `sim/waiter.sim.ts`, `sim/faults/kitchen-faults.ts` — real SQLite (`node:sqlite`, WAL) per seed in a fresh temp dir under `tkitchen-waiter-sim`, seeded schedule of locks, crash-restart (close all handles, reopen same files, new Deliverer, `wake()`), scheduler pumping; oracles INV-005/006/007 after every step, PRG-002 after drain; `finally` closes handles and removes the temp dir.

## One deviation from the issue text

The issue's contract sketch names the inbox seam `insertEvent`/`hasEvent(id)`. The repo lint rule `design/context-terms` (from CONTEXT.md, where "event" is an avoided word for Trigger) and `design/branded-ids` reject those declared names in any new file, and the lint ratchet cannot be raised without approval. The seam is therefore named `insertTrigger(trigger)` / `hasTrigger(key)`; `run.ts` and the tests adapt `KitchenStore` with a two-line object. Behaviour is identical: `KitchenStore.insertEvent` (`INSERT OR IGNORE` on the fixed id), then mark delivered.

## Checks (all observed in this session)

- Red first: new tests failed before implementation (`no such table: waiter_delivery`, missing `modules/waiter`).
- `npx vitest run modules/chat/tests/ modules/waiter/tests/` — 6 passed. Letter-in-same-transaction, rollback when the letter insert fails (SQLite trigger `RAISE(ABORT)`), plain chat writes no letter; one ping with settled fields, second wake inserts nothing; retry after a busy failure delivers.
- `npx vitest run modules/board-http/tests/waiter-ping.test.ts` — 2 passed: POST through the real route writes 1 `source='board'` row to `kitchen.db` and delivers the letter; a seeded pending letter is delivered by `wake()` on board start with no POST.
- `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` — `waiter DST: seeds=300 delivered=300 violations=0`; anti-vacuity test catches all four broken guards (random id per try, letter in a second transaction, mark-before-insert, start without `wake()`); sim temp root empty afterwards.
- Trace: `DST_SEED=7 DST_TRACE_OUT=...` then formal CLI — `Trace conformance PASS: waiter-board-ticket-02-mailbox (9 steps matched model + invariants)`. Trace kept beside this file as `dst-trace-waiter.jsonl`.
- Formal models: slice-1 model PASS (370 states), mailbox model PASS (753 states, INV-005..INV-009, PRG-002).
- `npm run verify` via `worker.ts run-check` — exit 0 (format, lint ratchet, lint guard, typecheck both programs, seams 225 modules, structure, unit tests, sim: board 200 seeds 0 violations, round 200 seeds 0 violations, waiter 300 seeds 0 violations, web build).

## Not covered

- Real CLI `tkitchen board` with real GitHub OAuth (sign-in off without credentials leaves chat unconfigured, so the CLI path cannot post in this environment); the route-level proof uses the same stores, ChatService wiring, and Deliverer that `runBoard` composes. This is the HITL surface of later issues.
