# Coverage ledger — Slice 3 (The waiter answers on the card)

Base: `F:/MyWork/tkitchen @ ab279b0d4531fd2fce1c7333d4d60c352dc78298` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md` from the trek session).
Spec: ledger D32–D48, INV-010..INV-015, PRG-003, Ticket 03 Edges, `plans/03-waiter-reads-and-replies.md`.

## Decisions and contracts

| Obligation | State | Proving criterion |
|---|---|---|
| D32 v1 moves `reply` + `escalate`; owner lookup + `"Host owner:"` fallback | covered by issue 16 | 16 AC1 (`validateMoves`), 16 AC4 (escalate with owner login and null) |
| D33 `kitchen.db` v2 upgrade (`judge_hold`, `judge_session`, `ping_answer`) under `BEGIN IMMEDIATE` + busy 5000 | covered by issue 13 | 13 AC1 (v1 → v2 in place), 13 AC2 (concurrent upgrade), 13 AC3–AC6 (`JudgeStore` methods) |
| D33 judge `KitchenStore` opened before Deliverer's zero-wait one | covered by issues 13, 17 | 13 implementation map, 17 AC3, 17 AC6 |
| D34 outbox on `judge_session` (commit → fixed `waiterReplyId` post → `post_result = 'posted'`), retry timer 1/2/4/8/30 s, start-up replay | covered by issues 16, 17 | 16 AC3, 16 AC9 (crash + busy seeds), 16 AC10(c), 17 AC3 (restart replay) |
| D35 `JudgeRouter` wake points 1–5, non-throwing `notify()`, per-card batching, async slot ownership, no polling | covered by issues 16, 17 | 16 AC3, 16 AC5 (batching), 16 AC6 (`notify` swallows errors, passes `ProcessCrash`), 17 AC1 (live composition) |
| D36 `ChatAuthorId = UserId \| "waiter"`, `appendWaiterEntry`, `postWaiterEntry`, `wireChatEntry` in chat, shared `publishChatEntry`, `waiter` badge, not a member | covered by issues 14, 17, 18 | 14 AC1–AC5, 17 AC1, 18 AC1; `CONTEXT.md` updated in trek session |
| D37 `waiter_delivery` columns (`answer`, `answer_reason`, `waiter_rev`) in-place upgrade, never-reset rev, higher-rev browser merge | covered by issue 15 | 15 AC1–AC5 |
| D37 `replied` only after outbox post; failures + reasons; Retry branches (`sending` / `received` / `409`); UI styling | covered by issues 16, 18, 19 | 16 AC3, 16 AC10(e), 18 AC2–AC3, 19 AC3, 19 AC5 |
| D38 `Disposition` union (`NoticeDisposition \| JudgeDisposition`), per-consumer parser, `listDispositions(filter?)`, `getHistory` git-only | covered by issues 13, 16 | 13 AC4 (writes judge Disposition), 13 AC7 (`notices` byte-identical), 16 AC3, 16 AC4 |
| D39 caps (`TKITCHEN_JUDGE_MAX_PARALLEL=1`, `MAX_PER_HOUR=10`, `TIMEOUT_S=180`), env fallback, deadline fail-then-abort, host slot held until idle / 10 s, late-decide fence, 5 s shutdown drain | covered by issues 12, 16, 17, 19 | 12 AC4 (overlap probe), 16 AC8 (per-card cap), 17 AC5 (env caps), 19 AC1–AC2 (deadline + fence), 19 AC6 (shutdown drain) |
| D40 Pi `1.7.0` + `typebox` `1.3.27` exact pins, single import folder `modules/judge/lib/adapters/`, bare loader, required `TKITCHEN_JUDGE_MODEL`, `check()` without prompt, transcripts in `~/.tkitchen/sessions/judge/` | covered by issues 12, 20 | 12 AC1–AC4, 20 AC6–AC7 |
| D41 `decide`-only tool, validation, invalid returns error, 1 nudge then `no-decide`, second valid `decide` ignored, abort settles only when idle | covered by issue 20 | 20 AC1–AC5 |
| D42 `buildJudgePrompt` fixed order, whole chat word for word (untrusted wrapper), no truncation, too-long → `not_answered` | covered by issue 16 | 16 AC2 |
| D43 coupled model + real-SQLite DST per seed (`ScriptedJudgeRunner`, 5 crash points, busy bursts, per-issue seeds, `DST_TRACE_OUT`) | covered by issues 16, 19 | 16 AC9–AC12, 19 AC7–AC9 |
| D44 `runner.check()` at start, NotReady log + `no waiter on this host`, Retry re-checks | covered by issues 16, 17, 19 | 16 AC7, 17 AC4, 19 AC5 |
| D45 one move per ping in batch; reply-to-reply flattened with `@<ping author login>` | covered by issues 14, 16 | 14 AC3, 16 AC1, 16 AC5 |
| D46 accepted on this machine; `README.md` host setup; second laptop in wayfinder ticket 05 | covered by issues 20, 21 | 20 AC8 (`README.md`), 21 AC1–AC2 (HITL smoke on this machine) |
| D47 `FileLock` optional file name; `tkitchen board` takes `board.lock` | covered by issue 13 | 13 AC8 |
| D48 archived cards skipped, running session aborted (`card archived`), committed unposted judgment `suppressed`, `postWaiterEntry` refuses archived | covered by issues 14, 16, 19 | 14 AC3, 16 (outbox suppress contract), 19 AC4 |
| Root `index.ts` exports `modules/judge`; `docs/MODULES.md` lists `judge` | covered by issue 12 | 12 AC6 (`npm run verify` / `npm run seams`) |

## Invariants and DST

| Obligation | State | Proving criterion |
|---|---|---|
| INV-010 ping judged ≤ 1 and stays judged | covered by issues 13, 16 | 13 AC4, 16 AC9, 16 AC10(b) |
| INV-011 ≤ 1 live session per card; host slot held until aborted session is idle | covered by issues 16, 19, 20 | 16 AC9, 16 AC10(a), 19 AC1, 19 AC7, 19 AC8(g), 20 AC5 |
| INV-012 ≤ 1 Chat entry per judgment move across crashes/retries/re-posts | covered by issues 14, 16 | 14 AC2, 16 AC9, 16 AC10(c) |
| INV-013 waiter-authored Chat entry never has a mailbox letter | covered by issues 14, 16 | 14 AC1, 16 AC9, 16 AC10(d) |
| INV-014 `replied` ⇒ judged `ping_answer` + reply entry in `board.db` | covered by issue 16 | 16 AC3, 16 AC9, 16 AC10(e) |
| INV-015 late `decide` after deadline or moved hold changes nothing | covered by issues 13, 19, 20 | 13 AC5, 19 AC1–AC2, 19 AC7, 19 AC8(h,i), 20 AC5 |
| PRG-003 every ping on a live card ends `replied` or `not_answered` (quiescence oracle) | covered by issues 16, 19 | 16 AC9, 16 AC10(f), 19 AC7 |
| Trace conformance with `model/judge.mjs` | covered by issues 16, 19 | 16 AC12 (base actions), 19 AC9 (full action set) |
| Cleanup (sim temp root empty on pass and fail) | covered by issues 16, 19 | 16 AC11, 19 AC7 |

## Callers (from `git grep` at Base `ab279b0`)

| Caller | Owner | Disposition |
|---|---|---|
| `modules/triggers/lib/contract.ts:18-22`, `store.ts:186,318`, `tests/sqlite.test.ts`, `tests/board-trigger.test.ts` | 13 | required edit |
| `modules/notices/lib/notices.ts:40-47` | 13 | required edit (`consumer: "notice"`) |
| `modules/rounds/lib/round.ts:298-307` | 13 | required edit (`NoticeDisposition`) |
| `sim/doubles/sim-store.ts:50`, `sim/faults/crash.ts:114` | 13 | required edit (pass filter through) |
| `modules/lock/lib/adapters/lock-file.ts` (`FileLock`) | 13 | required edit (optional `fileName`) |
| `modules/chat/lib/adapters/sqlite-store.ts:44-75`, `lib/wire.ts` | 14, 15 | required edit (14: `ChatAuthorId`, `appendWaiterEntry`, `wireChatEntry`; 15: `answer`/`rev` columns) |
| `sim/doubles/sim-board-stores.ts`, `sim/faults/kitchen-faults.ts` | 14, 15 | required edit (14: `appendWaiterEntry`; 15: rev 0 labels) |
| `sim/runner/waiter-runner.ts:14,219,316` | 15 | required edit (`waiterLabelOf`) |
| `modules/board-http/lib/contract.ts`, `server.ts`, `chat-routes.ts`, `card-routes.ts` | 14, 15, 19 | required edit (14: `publishChatEntry`; 15: `waiterLabel` in Retry; 19: `retryJudgePing`, `onCardArchived`) |
| `modules/cli/lib/adapters/run.ts` (`boardChat`, `runBoard`) | 13, 14, 15, 17, 19, 20 | ordered by blocking edges (13 lock/open order → 14 publisher → 15 label → 17 router → 19 retry/archive → 20 Pi runner) |
| `modules/chat/web.ts`, `modules/live/web.ts`, `src/lib/board-state.ts`, `src/app.tsx`, `src/lib/board-api.ts`, `src/components/card-chat-panel.tsx` | 14, 15, 18 | ordered by blocking edges (14 skip waiter member → 15 rev/statuses → 18 badge/styling/Retry body) |

## Edges (ledger "Ticket 03 Edges")

| Edge | State | Criterion |
|---|---|---|
| Board web app consumer (`src/`) | covered by issues 14, 15, 18 | 14 AC5, 15 AC4–AC5, 18 AC1–AC3 |
| `tkitchen notices` / `tkitchen export` unchanged | covered by issue 13 | 13 AC7 (`notices` byte-identical; `export` reads `event` only, unchanged) |
| Plan runner trek extends `modules/judge` later | deferred/out of scope | `JudgeStore` and `JudgeRunner` ports keep `modules/judge` isolated |
| Workload: ~43k-token chats, ≤10 starts/card/hr, 1 parallel/host | covered by issues 12, 16, 17 | 12 AC4 (43k-token timing), 16 AC2 (whole chat), 16 AC8, 17 AC5 |
| Setup: this machine only, my-pi at `F:\MyWork\my-pi`, v1 `kitchen.db` + slice-2 `board.db` upgrade in place | covered by issues 12, 13, 15, 20, 21 | 12 AC2, 13 AC1–AC2, 15 AC1, 20 AC8, 21 AC1–AC2 |
| Second laptop hosting | deferred to wayfinder ticket 05 | D46 |

## Baseline at Base

- `npm run verify` at `ab279b0` (2026-12-03): **PASS** — `format:check` (237 files), `lint` (157 diagnostics, none above baseline), `lint:guard`, `typecheck`, `seams` (229 modules, 947 dependencies), `verify:structure` (111 production files), unit tests (43 files, 271 passed / 0 failed), sim tests (8 files, 25 passed / 0 failed; board 200 seeds, round 200 seeds, waiter 300 seeds, 0 violations), `build:web` passed.
- Final model check (re-run after the cut's ledger edits): **PASS** (9,847 states, 24,664 transitions, 15 INV, 3 PRG, mutants 20/20 killed, all ledger IDs modeled), exit 0, 2026-12-03.

## Audit findings

- Plausible wrong implementations checked against criteria:
  - caret range on Pi SDK or leaking SDK import outside `modules/judge/lib/adapters/` → 12 AC1, 20 AC6;
  - `notices` failing on judge Dispositions → 13 AC7;
  - waiter reply writing a mailbox letter (`@waiter` self-loop) → 14 AC1, 16 AC10(d);
  - stale GET overwriting a newer `waiter_status` frame → 15 AC4–AC5;
  - `replied` projected before outbox post → 16 AC3, 16 AC10(e);
  - duplicate replies on restart/busy → 14 AC2, 16 AC9, 16 AC10(c), 17 AC3;
  - host slot freed before aborted session is idle → 19 AC1, 19 AC8(g), 20 AC5;
  - late `decide` after deadline committing → 13 AC5, 19 AC1–AC2, 19 AC8(h,i), 20 AC5;
  - Retry creating a new entry or skipping readiness re-check → 19 AC5.
- Every item is covered.

Coverage gaps: None.
