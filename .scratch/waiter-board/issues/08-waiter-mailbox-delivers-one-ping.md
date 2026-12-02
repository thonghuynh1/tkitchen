---
repo: F:/MyWork/tkitchen
slice: 2
parent_tickets: [02-waiter-reaches-the-owner]
covers_decisions: [D19, D26, D27, D28, D30]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 2
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen`

## What to build

The tracer bullet (D28): a member posts a Chat entry that says `@waiter`; the entry and its **Waiter mailbox** letter are saved in one `board.db` transaction; the board's deliverer writes exactly one **Waiter ping** into `kitchen.db` and marks the letter delivered — across board crashes, with or without `tkitchen serve` running. Ships the real-SQLite DST harness with cleanup that every later slice-2 issue extends. Covers **D19**, **D27**, **D28**, **D30**, **INV-005**, **INV-006**, **INV-007**, and **PRG-002** (crash and short-lock paths).

Write the oracles first and see them fail (red), then build until the seeds pass.

## Implementation map

### Accepted decisions (carry verbatim)

- **D19**: posting a chat entry with `mentionsWaiter = true` writes the entry and one mailbox letter in ONE `board.db` transaction. A deliverer inside `tkitchen board` writes the Trigger to `kitchen.db` through `KitchenStore.insertEvent` (`INSERT OR IGNORE` on a fixed id), then marks the letter `delivered`. Event-driven, no polling: `deliverer.wake()` after the commit, once on board start, and one `Scheduler` timer at `due_at` only after a failed try. Nothing runs while the mailbox is empty.
- **D30**: one SQLite connection must write the entry and its letter, so `SqliteChatStore` owns `waiter_delivery` (DDL) and writes the letter inside `appendEntry`'s transaction; it also implements `WaiterMailbox`. New module `modules/waiter/` owns the pure parts. Dependencies: `chat → waiter` (types only); `waiter → triggers, cards, identities, platform`; `waiter` never imports `chat`.
- **D27**: the DST runs on real SQLite (`node:sqlite`, WAL) in a fresh temp folder per seed; crash = drop the process objects and reopen the same files, then `wake()`. **Cleanup**: every seed closes all `DatabaseSync` handles, then removes its temp folder (incl. `-wal`/`-shm`) in a `finally`, on pass and on failure; after the sweep the sim temp root is empty (asserted). Windows refuses to delete open SQLite files.
- **D28**: this issue's own faults are its acceptance criteria.

### Contracts

```ts
// modules/waiter/lib/contract.ts  (new module: lib/contract.ts, lib/, index.ts, adapters.ts only if Node is needed)
export type LetterStatus = "pending" | "delivered" | "failed";
export interface WaiterLetter {
  entryId: string; cardId: CardId; seq: number; authorId: UserId; text: string; createdAt: string;
  status: LetterStatus; attempts: number; dueAt: string;
}
export interface WaiterMailbox {
  dueLetters(now: Date): WaiterLetter[];            // status 'pending' AND due_at <= now, by due_at
  markDelivered(entryId: string, at: Date): void;
  recordFailure(entryId: string, attempts: number, dueAt: Date): void;
  markFailed(entryId: string): void;                // used by issue 10
}
export interface KitchenInbox { insertEvent(trigger: Trigger): void; hasEvent(id: string): boolean }
```

- `waiterPingId(cardId, entryId)` = `sha256("board-waiter\0" + cardId + "\0" + entryId)` hex (`node:crypto` is allowed in pure lib).
- `waiterPing(letter, machine): BoardTrigger` = `{ id: waiterPingId(...), source: "board", threads: ["board:" + cardId], actor: authorId, human: true, addressed: "direct", at: createdAt, text, channel: null, url: null, machine, meta: { cardId, entryId, seq } }` (`BoardTrigger` from issue 07).
- `Deliverer` (`modules/waiter/lib/deliverer.ts`): deps `{ mailbox, inbox, clock, scheduler, machine, backoffMs = [1000, 2000, 4000, 8000], maxTries = 5, onChange?: (letter: WaiterLetter, status: LetterStatus) => void }`. `wake()`: if already running, mark "run again" and return; else loop over `dueLetters(now)`: `inbox.insertEvent(waiterPing(l))` then `mailbox.markDelivered` and `onChange(l, "delivered")`; a throw → `attempts + 1`, `recordFailure(entryId, attempts, now + backoffMs[attempts-1])`, and one `scheduler.sleep(delay).then(() => wake())`. The give-up at `maxTries` is issue 10; here, keep retrying with the last backoff after the list runs out.
- `board.db` DDL (in `SqliteChatStore`, `CREATE TABLE IF NOT EXISTS`, so an existing slice-1 `board.db` gains it on open):
  `waiter_delivery(entry_id TEXT PRIMARY KEY REFERENCES messages(id), status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, delivered_at TEXT)`.
- `SqliteChatStore.appendEntry(entry)`: inside its existing `runInTx`, after inserting the message, when `entry.mentionsWaiter` insert the letter (`status 'pending'`, `attempts 0`, `due_at = created_at`). `SqliteChatStore implements ChatStore, WaiterMailbox` (`dueLetters` joins `messages` for card, seq, author, text, created_at).
- Wake after save: `ChatServiceDeps` gains `onWaiterLetter?: () => void`; `postEntry` calls it after a successful append when `mentionsWaiter` is true. `run.ts` passes `() => deliverer.wake()`.

### Wiring (`modules/cli/lib/adapters/run.ts`, `runBoard`)

When chat is configured: open `new KitchenStore(storePath())` (same path `serve` uses), build `Deliverer({ mailbox: chatStore, inbox: kitchenStore, clock: new SystemClock(), scheduler: new SystemScheduler() (`modules/platform/lib/adapters/env.ts:11`, via `modules/platform/adapters.ts`), machine: machineName() })`, pass `onWaiterLetter` into `ChatService`, call `deliverer.wake()` once after the server starts (crash recovery), and close the kitchen store on shutdown. Export `modules/waiter` from the root `index.ts`; add `waiter` to the module list in `docs/MODULES.md`.

### Callers of changed symbols

- `ChatService.postEntry` — `modules/board-http/lib/adapters/chat-routes.ts:147` **unchanged** (signature same); `sim/runner/board-runner.ts:427,542` **unchanged** (in-memory doubles; no `onWaiterLetter`).
- `ChatStore.appendEntry` — `modules/chat/lib/service.ts:57-67` caller **unchanged**; in-memory double in `sim/doubles/sim-board-stores.ts` **unchanged** (slice-1 sim does not deliver).
- `runBoard` — **required edit** as above.

### DST harness (new; extended by issues 09–11)

- `sim/runner/waiter-runner.ts` + `sim/waiter.sim.ts` (run by `vitest.sim.config.ts`); seeds from `DST_SEEDS` (default 300) or `DST_SEED`; seeded PRNG from `sim/world/rng.ts`; sim clock from `sim/world/clock.ts`; a sim `Scheduler` that the runner advances.
- Each seed: `mkdtemp` under `join(tmpdir(), "tkitchen-waiter-sim")`; real `SqliteChatStore` + `SqliteCardStore` + `KitchenStore` on files there; `FaultyKitchenInbox` (`sim/faults/kitchen-faults.ts`) wraps `KitchenStore` and throws an `SQLITE_BUSY`-like error while a scheduled lock is on; `CrashInjector.crossing(label)` (`sim/faults/crash.ts`) at `after-entry-commit`, `after-kitchen-write`, `before-mark`; a crash closes every handle, reopens the same files, builds a new deliverer, and calls `wake()`.
- Oracles after every step, reading the real files: INV-005 (per entry, `SELECT count(*) FROM event WHERE id = waiterPingId(...)` ≤ 1), INV-006 (every `messages` row with `mentions_waiter = 1` has a `waiter_delivery` row), INV-007 (every `delivered` letter has its event row), PRG-002 (after faults stop and the scheduler drains, no letter is `pending`).
- `finally`: close all handles, `rmSync(dir, { recursive: true, force: true })`; after the sweep, assert the `tkitchen-waiter-sim` root has no entries.
- `DST_TRACE_OUT=<file>`: write one JSON line per step `{ action, state }` using the action names and state fields of `.scratch/waiter-board/model/mailbox.mjs` (`memberPostsWaiter`, `deliverInsert`, `deliverMark`, `deliverFails`, `kitchenLocks`, `kitchenUnlocks`, `boardCrashes`, `boardStarts`; later issues add `browserResendsPost`, `memberRetries`), in a trace mode that keeps the model's bounds (≤ 2 crashes, ≤ 2 locks) and `maxTries = 2`.

### Mechanics left to implementer

File names inside `modules/waiter/lib/`, helper names, the sim scheduler's shape, the trace projection helper.

## Acceptance criteria

- [ ] Posting `@waiter …` saves the entry and its pending letter in one transaction; plain chat saves no letter
  - Run: `npx vitest run modules/chat/tests/`
  - Test: `planned` → `modules/chat/tests/waiter-letter.test.ts` → `appendEntry writes the letter in the same transaction`
  - Expected: after posting `"@waiter can you look at this?"`, `waiter_delivery` has 1 row (`pending`, attempts 0) for that entry; after posting `"hello"`, 0 rows; if the letter insert throws (test-only failing store), the message row is also absent.
  - Fails when: the letter is written outside the entry's transaction or by a second connection.

- [ ] The deliverer turns one letter into exactly one Waiter ping and marks it delivered
  - Run: `npx vitest run modules/waiter/tests/`
  - Test: `planned` → `modules/waiter/tests/deliverer.test.ts` → `delivers one Waiter ping with the settled fields`
  - Expected: `kitchen.db` holds 1 event: id = `waiterPingId(card, entry)`, `source: "board"`, `threads: ["board:<card>"]`, `actor: "github:2"`, `human: 1`, `addressed: "direct"`, `text` = the entry text, `meta = { cardId, entryId, seq }`; the letter is `delivered`; waking again changes nothing.
  - Fails when: the id is random, a field differs, or a second wake inserts again.

- [ ] Real wiring: `tkitchen board` delivers a ping to `kitchen.db` with `serve` not running, and delivers a pending letter after a restart
  - Run: `npx vitest run modules/board-http/tests/waiter-ping.test.ts`
  - Test: `planned` → `waiter-ping.test.ts` → `board writes the Waiter ping through real routes` and `pending letter is delivered on board start`
  - Expected: POST through the real route → within 1 s `kitchen.db` (in the test's `TKITCHEN_HOME`) has 1 `source='board'` row; a `board.db` seeded with a `pending` letter and a board started on it → 1 row and the letter `delivered`, no POST needed.
  - Fails when: the deliverer is not wired in `runBoard`, or start does not call `wake()`.

- [ ] DST: crash and short-lock seeds hold INV-005, INV-006, INV-007 and PRG-002 on real SQLite
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Test: `planned` → `sim/waiter.sim.ts` → `waiter DST holds INV-005..INV-007 and PRG-002 across crashes and lock bursts`
  - Expected: 300 seeds, 0 violations; locks in this issue last fewer than 5 tries.
  - Fails when: any oracle breaks on any seed (replay with `DST_SEED=<n>`).

- [ ] DST catches each guard being broken (anti-vacuity), and regression traces from the grill pass
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Test: `planned` → `sim/waiter.sim.ts` → `harness catches broken guards`
  - Expected: with a test-only switch each, (a) a fresh random Trigger id per try fails INV-005, (b) writing the letter in a second transaction with a crash between fails INV-006, (c) marking delivered before the insert fails INV-007, (d) start without `wake()` fails PRG-002 — each within the 300 seeds.
  - Fails when: a broken guard passes every seed.

- [ ] DST cleans up after itself
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  - Expected: after the run, `join(tmpdir(), "tkitchen-waiter-sim")` is empty or absent, including after a seed that failed on purpose in the anti-vacuity test.
  - Fails when: any temp folder, `-wal` or `-shm` file is left behind.

- [ ] DST trace conforms to the design model
  - Run: `DST_SEED=7 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-waiter.jsonl npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/mailbox.mjs --trace .scratch/waiter-board/model/dst-trace-waiter.jsonl`
  - Expected: exit 0 (every step is a legal model transition and holds every INV).
  - Fails when: the code takes a step the model forbids.

- [ ] The repo gate stays green
  - Run: `npm run verify` (LF worktree)
  - Expected: passes; `npm run seams` accepts `chat → waiter` and rejects nothing new.

## Blocked by

- Local: `07-kitchen-reads-board-triggers.md` — provides `BoardTrigger`, `KitchenStore.hasEvent`, WAL on `kitchen.db`, and git-only notices/export. Consumer: `waiterPing()` returns `BoardTrigger`; `Deliverer` uses `KitchenStore` as `KitchenInbox`. Proof: the deliverer test above reads the row back through `KitchenStore.listTriggers({ source: "board" })`.

## QA review (2026-12-02)

- **Verdict: fail** at `40ce500f15315ea5d11f2ba739ddedac76ec6594`. The real board strands a pending letter if it restarts before the letter's persisted `due_at`. After the deadline, the letter is still pending with no ping; a second restart delivers it. The same short Kitchen lock without a restart retries successfully.
- All nine repository gate checks passed via pinned replays. The focused tests and the model trace check also passed; they do not cover a real restart before a retry is due.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q08-40ce500/evidence.md`.

## QA re-review (2026-12-02)

- **Verdict: pass** at `4899c4f4c310d155cfb4e92a8f90c8182f0759f8`. The same real-board probe reproduced zero pings on the prior commit and exactly one on the repair. The repaired board started before the saved retry deadline and delivered without a second restart, new post, or manual wake.
- All nine pinned gate checks replayed successfully. Fresh focused tests and mailbox trace conformance passed. The checked-in test covers scheduling but calls `wake()` itself; the evidence probe covers real CLI startup.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q08-rereview-4899c4f/evidence.md`.
