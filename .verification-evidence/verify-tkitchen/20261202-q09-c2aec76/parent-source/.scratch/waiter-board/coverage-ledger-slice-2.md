# Coverage ledger — Slice 2 (Waiter ping reaches the kitchen)

Base: `F:/MyWork/tkitchen @ de43ae20848ba9c283ee81b5b7238faff62c45c9` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `README.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md` from the trek session).
Spec: ledger D19–D30, "Contracts settled at the cut", INV-005..INV-009, PRG-002, Ticket 02 Edges.

## Decisions and contracts

| Obligation | State | Proving criterion |
|---|---|---|
| D19 entry + letter in one `board.db` transaction | covered by issue 08 | 08 AC1 (letter in same tx; failing letter insert leaves no message) |
| D19 deliverer writes one Waiter ping, INSERT OR IGNORE, marks delivered | covered by issue 08 | 08 AC2 |
| D19 wake on save / on start / retry timer, no polling | covered by issue 08 | 08 AC3 (start delivers pending letter), 08 AC4 (DST lock bursts), 08 AC5(d) |
| D19 `serve` need not run | covered by issue 08 | 08 AC3 (no serve process) |
| D19 `KitchenStore` WAL + busy_timeout | covered by issue 07 | 07 AC4 |
| D20 Order slip: repeat → 200 + saved entry, no row/letter/frame | covered by issue 09 | 09 AC1 |
| D20 Order slip validation → 400, nothing written | covered by issue 09 | 09 AC2 |
| D20 uniqueness per (card, author, slip) | covered by issue 09 | 09 AC3 |
| D20 web composer: one slip per Send, reused after failed send | covered by issue 09 | 09 AC5 |
| D20 Waiter ping id recipe | covered by issue 08 | 08 AC2 |
| D21 `Trigger` union, parser per source, `bad event source` | covered by issue 07 | 07 AC1 |
| D21 notices git-only, output unchanged | covered by issue 07 | 07 AC2 |
| D22 export git-only, `tkitchen.export/1`, cursor | covered by issue 07 | 07 AC3 |
| D23 give up after 5 tries at 0,1,2,4,8 s | covered by issue 10 | 10 AC1 |
| D24 read before give-up | covered by issue 10 | 10 AC1, AC2 |
| D24 Retry route (202 / 409 / 403 / 404, no partial change) | covered by issue 10 | 10 AC3, AC4 |
| D24 Retry button in the web | covered by issue 11 | 11 AC3 |
| D25 `waiter` field on POST / catch-up / message_created | covered by issue 11 | 11 AC1 |
| D25 `waiter_status` frame, members only | covered by issue 11 | 11 AC2 |
| D25 label in UI, live | covered by issue 11 | 11 AC3 |
| D26 `CONTEXT.md` terms | done in trek session (no issue, user's call) | `npm run lint` held after the edit; issues use the terms (lint `design/context-terms`) |
| D27 real SQLite DST per seed, crash = reopen files | covered by issue 08 | 08 AC4 |
| D27 cleanup (close then delete, on pass and fail; root empty) | covered by issue 08 | 08 AC6; re-asserted in 09/10/11 DST ACs |
| D28 each issue's faults are its AC | covered by issues 08–11 | each issue's DST AC |
| D29 in-place upgrade of slice-1 `board.db` | covered by issue 09 | 09 AC4 (fixture) |
| D30 chat store owns `waiter_delivery`; `modules/waiter` pure; `chat → waiter` only | covered by issue 08 | 08 AC1 + 08 AC8 (`npm run seams`) |
| Root `index.ts` exports `modules/waiter`; `docs/MODULES.md` lists it | covered by issue 08 | 08 AC8 (`verify:structure`) |

## Invariants and DST

| Obligation | State | Proving criterion |
|---|---|---|
| INV-005 one entry → ≤ 1 Trigger | covered by issue 08 | 08 AC4, AC5(a) |
| INV-006 entry never without its letter | covered by issue 08 | 08 AC4, AC5(b) |
| INV-007 delivered only after kitchen has it | covered by issue 08 | 08 AC4, AC5(c) |
| INV-008 one Order slip → one entry | covered by issue 09 | 09 AC6 |
| INV-009 not delivered ⇒ kitchen lacks it (+ grill counterexample regression) | covered by issue 10 | 10 AC2, AC5 |
| PRG-002 every letter ends delivered or failed | covered by issue 08 (crash/short lock) | 08 AC4, AC5(d); long-lock path re-asserted by 10 AC5 (consumer, not co-owner) |
| Status frames match letter state | covered by issue 11 | 11 AC4 |
| Trace conformance with `mailbox.mjs` | covered by issue 08 | 08 AC7; 10 AC6 extends with give-up and Retry steps |
| Seeds `DST_SEEDS` / replay `DST_SEED` / `DST_TRACE_OUT` | covered by issue 08 | 08 AC4, AC7 |

## Callers (from `git grep` at Base)

| Caller | Owner | Disposition |
|---|---|---|
| `modules/notices/lib/notices.ts:53,60` | 07 | required edit |
| `modules/rounds/lib/round.ts:301` | 07 | required edit (type) |
| `modules/export/lib/adapters/export-store.ts:16-55`, `export.ts:15,34,216` | 07 | required edit |
| `sim/doubles/sim-store.ts`, `sim/faults/crash.ts`, `sim/world/world.ts`, `sim/actors/exporter.ts`, `sim/serve.sim.ts`, `sim/scenarios/*` (`listTriggers()`) | 07 | unchanged — git-only worlds |
| `modules/board-http/lib/adapters/chat-routes.ts:147` (`postEntry`) | 09 | required edit (orderSlip) |
| `sim/runner/board-runner.ts:427,542` (`postEntry`) | 09 | required edit (pass a slip) |
| `sim/doubles/sim-board-stores.ts` chat double | 09 (slip lookup), 11 (`waiter: null`) | required edit — separate symbols |
| `src/app.tsx:306` (`postChatEntry`) | 09 | required edit |
| `src/app.tsx:158,159,204` (frames, entry parse) | 11 | required edit |
| `chat-routes.ts:46,116,156` (`wireChatEntry`) | 11 | required edit |
| `modules/live/lib/hub.ts:5,83` | — | unchanged — generic over kinds |
| `modules/cli/lib/adapters/run.ts` `runBoard` | 08 (deliverer), 11 (onChange → live) | separate edits, ordered by blocking edges |

## Edges (ledger "Ticket 02 Edges")

| Edge | State | Criterion |
|---|---|---|
| Web app consumer | covered by issues 09, 11 | 09 AC5, 11 AC3 |
| notices / export unchanged | covered by issue 07 | 07 AC2, AC3 |
| rounds type only | covered by issue 07 | 07 AC5 (`npm run verify` typecheck) |
| ticket 03 waiter | deferred/out of scope | ticket 03 extends `waiter.status` (placeholder D25) |
| Workload: < 1 s to received | covered by issue 08 | 08 AC3 ("within 1 s") |
| Workload: ~15 s to not delivered | covered by issue 10 | 10 AC1 (sim times 0,1,2,4,8 s) |
| Setup: board + serve both write `kitchen.db` | covered by issue 07 (WAL), 08 (DST locks) | 07 AC4, 08 AC4 |
| Setup: serve not running | covered by issue 08 | 08 AC3 |
| Setup: existing `kitchen.db` user_version 1, no migration | covered by issue 07 | 07 AC4 (user_version unchanged) |
| Setup: existing slice-1 `board.db` | covered by issue 09 | 09 AC4 |
| Live home-PC run with real GitHub + tunnel | HITL | existing issue 06 (unchanged); W-scenarios run headless |

## Baseline at Base

- `npm run verify` (LF worktree): see "Baseline result" below.
- `DST_SEEDS=50 npm run test:sim`: see below.

### Baseline result

- `npm run verify` in an LF worktree at `de43ae2`: **PASS** — unit 239 passed / 0 failed (35 files), sim 23 passed / 0 failed (7 files), build passed. Log: `.scratch/waiter-board/evidence/slice-2-baseline-verify.log`. No pre-existing failures.
- `DST_SEEDS=50 npm run test:sim`: **PASS** — board 50 seeds, 654 steps, 0 violations; round 200 seeds, 0 violations.
- Worktree and `node_modules` junction removed afterwards; `git worktree list` shows only the main checkout.
- Final model check re-run after the cut's ledger edits: PASS (43,986 states, 9 INV, 2 PRG, mutants 11/11, ledger ids all modeled), exit 0.

## Audit findings

- A plausible wrong implementation per decision was checked against the criteria: random Trigger id (08 AC5a), letter on a second connection (08 AC1, AC5b), mark before insert (08 AC5c), no wake on start (08 AC3, AC5d), slip ignored (09 AC1, AC6), slip unique per card only (09 AC3), upgrade dropping rows (09 AC4), give-up without read (10 AC5), Retry making a new entry (10 AC3), frame to removed member (11 AC2), notices reading board rows (07 AC2). Each is caught. Resolution: incorporated.
- `orderSlip` required breaks older web bundles: none exist outside `src/` (edge confirmed). Resolution: incorporated (09 updates the client in the same issue).

Coverage gaps: None.
