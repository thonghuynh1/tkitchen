---
repo: F:/MyWork/tkitchen
slice: 2
parent_tickets: [02-waiter-reaches-the-owner]
covers_decisions: [D19, D21, D22]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 2
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen`

## What to build

Make `kitchen.db` safe for a second Source before anything writes one: a Trigger can be a git Trigger or a board Trigger (a **Waiter ping**), every reader of `kitchen.db` survives a board row, `tkitchen notices` and `tkitchen export` keep printing exactly what they print today (git only), and `KitchenStore` can take writes from two processes (`serve` and `board`). Covers **D21**, **D22**, and the `KitchenStore` part of **D19**.

## Implementation map

### Accepted decisions (carry verbatim)

- **D21**: board Triggers share the one `event` table. `Trigger.meta` is chosen by `source`. Notices stays git-only: `formatHistory` reads `listTriggers({ source: "git" })`; output unchanged.
- **D22**: `tkitchen export` skips board Triggers: `ReadOnlyExportStore.rowsAfter` reads `WHERE seq > ? AND source = 'git'`; schema stays `tkitchen.export/1`, output identical to today.
- **D19 (kitchen part)**: two processes now write `kitchen.db`, so `KitchenStore` sets `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 5000` on open (as `SqliteChatStore` does).

### Contracts

```ts
// modules/triggers/lib/trigger.ts
export interface BaseMovedMeta { base: string; oldHead: string; newHead: string }   // unchanged
export interface WaiterPingMeta { cardId: string; entryId: string; seq: number }    // new
interface TriggerFields { id: string; threads: string[]; actor: string; human: boolean; addressed: string | null;
  at: string; text: string | null; channel: string | null; url: string | null; machine: string }
export interface GitTrigger extends TriggerFields { source: "git"; meta: BaseMovedMeta }
export interface BoardTrigger extends TriggerFields { source: "board"; meta: WaiterPingMeta }
export type Trigger = GitTrigger | BoardTrigger;
```

- `baseMovedTrigger(...)` returns `GitTrigger`.
- One parser in `modules/triggers` (exported through `modules/triggers/adapters.ts`, which export already imports from): `parseTriggerMeta(source: string, text: string)`. `git` → checks `base/oldHead/newHead` strings (today's rule, error `bad event meta`); `board` → checks `cardId`, `entryId` strings and `seq` integer (error `bad event meta`); any other source → throws `bad event source`. Replace `parseTriggerMeta` in `modules/triggers/lib/adapters/store.ts:271` and the copy in `ReadOnlyExportStore.readTrigger` (`modules/export/lib/adapters/export-store.ts:16-40`) with it.
- `KitchenStore` (`modules/triggers/lib/adapters/store.ts`):
  - constructor: after opening, `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`. `user_version` stays `1`; no DDL change.
  - `hasEvent(id: string): boolean` — new.
  - `listTriggers(filter?: { source: "git" | "board" })` — with a filter, SQL `WHERE source = ?`; without, every row (now parsed per source).
  - `exportRowsAfter(seq)` — `AND source = 'git'` (keeps `sim/doubles/sim-store.ts` in step with the real export).
  - `Store` contract (`modules/triggers/lib/contract.ts:15`) — `listTriggers(filter?)` signature follows.
- Export line type (`modules/export/lib/export.ts:34`): `meta: BaseMovedMeta` (export only reads git rows).

### Callers of changed symbols (from `git grep`)

- `modules/notices/lib/notices.ts:53` `store.listTriggers()` — **required edit**: `listTriggers({ source: "git" })`. `:60` `event.meta.base` — compiles once the list is `GitTrigger[]` (narrow by the filter's return type or a `source === "git"` guard).
- `modules/rounds/lib/round.ts:301` `trigger.meta.base` — **required edit (type only)**: its events are the round's own `GitTrigger`s; type them so.
- `modules/export/lib/adapters/export-store.ts:16-40,55` — **required edit**: shared parser, `source = 'git'` filter.
- `modules/export/lib/export.ts:15,34,216` — **required edit (type)**.
- `sim/doubles/sim-store.ts:28-35`, `sim/faults/crash.ts:103-105`, `sim/world/world.ts:92`, `sim/actors/exporter.ts:23`, `sim/serve.sim.ts`, `sim/scenarios/*.sim.ts` — `listTriggers()` with no filter: **unchanged — git-only worlds**; fix types only if the union requires.
- `modules/triggers/lib/adapters/store.ts:144-199` `insertEvent` / `applyRound` — **unchanged** (`INSERT OR IGNORE` on `event.id` is the dedupe D19 relies on).

### Mechanics left to implementer

Helper names, where the narrowing helper lives, test file names.

## Acceptance criteria

- [ ] A `kitchen.db` holding git Triggers and one board Trigger lists every row without throwing, each with its own meta
  - Run: `npx vitest run modules/triggers/tests/`
  - Test: `planned` → `modules/triggers/tests/board-trigger.test.ts` → `lists git and board Triggers with meta per source`
  - Expected: `listTriggers()` returns 2 items; the git item has `meta.base`, the board item has `meta = { cardId, entryId, seq }`; `listTriggers({ source: "git" })` returns only the git item; a row with `source = 'forge'` throws `bad event source`; a board row with `seq: "1"` throws `bad event meta`.
  - Fails when: the parser still assumes git meta, or the filter is ignored.

- [ ] `tkitchen notices` history prints the same text with and without a board row in `kitchen.db`
  - Run: `npx vitest run modules/notices/tests/`
  - Test: `planned` → `modules/notices/tests/history-git-only.test.ts` → `history ignores board Triggers`
  - Expected: `formatHistory(history(store))` output is byte-identical for a fixture store before and after inserting one board Trigger.
  - Fails when: notices reads unfiltered rows (prints `base=undefined` or throws).

- [ ] `tkitchen export` writes the same lines with and without a board row, and its cursor still validates
  - Run: `npx vitest run modules/export/tests/`
  - Test: `planned` → `modules/export/tests/export-git-only.test.ts` → `export skips board Triggers and keeps tkitchen.export/1`
  - Expected: header `schema: "tkitchen.export/1"`; the event lines equal the git-only export; `end.events` counts git rows only; exporting again from the returned cursor yields 0 events when only a board row was added after it.
  - Fails when: export reads every row, or throws `bad event meta`.

- [ ] `KitchenStore` opens in WAL with a busy timeout and answers `hasEvent`
  - Run: `npx vitest run modules/triggers/tests/`
  - Test: `planned` → `modules/triggers/tests/board-trigger.test.ts` → `kitchen store is WAL with busy timeout and hasEvent`
  - Expected: `PRAGMA journal_mode` = `wal`; `PRAGMA busy_timeout` = `5000`; `hasEvent(id)` is `false` before and `true` after `insertEvent`; inserting the same id twice leaves 1 row.
  - Fails when: either PRAGMA is missing or `hasEvent` is absent.

- [ ] The repo gate stays green
  - Run: `npm run verify` (in an LF worktree on this Windows checkout; see journal "What surprised us")
  - Expected: passes, no new lint above `lint-baseline.json`.

## Blocked by

None - can start immediately.

## Comments

- Independent QA on `0046c2d7179139f2c638d5519917d2ed23490ce2`: verdict **fail**. A board insert racing a git round can return normally without persisting the new id. Both choose the same unique sequence and `INSERT OR IGNORE` suppresses the collision. Mixed-source reads, git-only CLI output and cursor, and the recorded nine-check gate passed.
- Evidence and deterministic two-process reproduction: `C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q07-independent-0046c2d/evidence.md`.

- Independent re-review on `f73c1977e9f2ce6d485ef3690886f4a259746b62`: verdict **fail**. The previous sequence collision is fixed; both writers now persist their rows when the database is initialized. On simultaneous first startup, one process still fails at WAL setup or schema creation (6/8 attempts, 5/8 on rerun). Git-only CLI output and cursor and all nine recorded checks passed. [Evidence and replay](C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q07-rereview-f73c197/evidence.md).

- Independent QA on ed44c00 (`ed44c00e5c08ff00a85bc67abc9e4620f3574a50`): verdict **pass**. The same cold-start probe failed on 4/8 baseline attempts and passed 16/16 on this revision, with both writers' rows persisted. The sequence-race probe, focused suites, CLI comparisons, and all nine recorded verification checks passed. [Evidence](C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q07-rereview-ed44c00/evidence.md).
