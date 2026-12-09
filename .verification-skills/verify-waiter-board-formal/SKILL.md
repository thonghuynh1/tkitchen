---
name: verify-waiter-board-formal
description: Re-run the waiter board's formal checks (TS design model, seeded DST sweep, model-to-code trace conformance, and the guard-break probe) whenever code under modules/identities, modules/cards, modules/chat, modules/live, modules/board-http, modules/waiter, modules/judge, modules/triggers, modules/plans, modules/router, modules/dispatcher, modules/cli or sim/ changes, including a feedback fix that changes routing.
---

# Verify the waiter board formally

A fix that changes routing or a run's lifecycle (router, dispatcher, judge outbox, CLI wiring) reruns the trace conformance below, not only its own probe. Slice 5's FB-3 passed its probe while breaking the seed-1234 trace (FB-14).

Promoted from Slice 1 indicate (2026-12-01, `f0d0db5`). Model: `.scratch/waiter-board/model/model.mjs` (INV-001..INV-004, PRG-001); mutants: `.scratch/waiter-board/model/mutants.mjs`. Formal CLI: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js`.

## Invariants and their harm

- **INV-001**: only the host owner creates cards; non-members never hold an open live stream for a card. Harm: a stranger reads private chat.
- **INV-002**: a removed member never rejoins with an invite link created before or at their removal. Harm: a kicked person comes back.
- **INV-003**: a non-member never receives messages posted after removal, by SSE or catch-up. Harm: private chat leaks.
- **INV-004**: an archived card has no active invite, no non-owner members, no open streams. Harm: a deleted card stays reachable.
- **PRG-001**: an active member who missed messages during a disconnect can always catch up.

## Run (from the repo root)

1. Model: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/model.mjs` → 370 states, all properties pass; mutants 5/5 killed.
2. Sweep: `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts` → `violations=0`, every coverage counter > 0.
3. Replay: `DST_SEED=42` twice → identical trace (`traceHash`).
4. Trace conformance, per seed in 1, 7, 42, 1234, 99999: `DST_SEED=<n> DST_TRACE_OUT=<dir>/trace-<n>.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts`, then `cli.js .scratch/waiter-board/model/model.mjs --trace <dir>/trace-<n>.jsonl` → exit 0.
5. Guard breaks: `bash .scratch/waiter-board/evidence/slice-1-probes/gate-catches-guard-breaks.sh` → baseline passes and every patch `CAUGHT`.

## Verdicts

Steps 1–4 all pass → `hard_pass`; record seeds, steps and bounds. Any failing seed or trace mismatch → `hard_fail` with `DST_SEED=<n> pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts` as the replay. Never weaken an invariant, the fault matrix, the coverage assertion, or the model to pass.

## Limits

- Model bounds: one card, two members, two messages, two invite versions; progress is reachability, not fairness.
- The DST drives in-memory doubles and calls hub revocation itself: it does not exercise SQLite or HTTP route wiring (FB-3). Step 5 and the CLI journey (`verify-tkitchen`, `features/waiter-board.md`) cover those layers.
- At `f0d0db5`, `DST_SEEDS=50` fails its own `serverRestartCatchUp` coverage assertion (FB-3); use 200+ seeds.

## Waiter mailbox (slice 2)

Added at slice 2 indicate (2026-12-02, `bb13570`). Model: `.scratch/waiter-board/model/mailbox.mjs` (INV-005..INV-009, PRG-002; definitions in `.scratch/waiter-board/ledger.md`); mutants: `mailbox-mutants.mjs`. Harm: a duplicate or lost Waiter ping, or a member shown the wrong status.

1. Model: `cli.js .scratch/waiter-board/model/mailbox.mjs` → 753 states, all properties pass; mutants 6/6 killed. Combined ledger model: 43,986 states, 11/11.
2. Sweep (real SQLite, use a private `TMP`/`TEMP`): `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` → `violations=0`, `gaveUp`, `retryDelivered`, `crashInserted` all > 0; no `%TEMP%\tkitchen-waiter-sim-*` folder left afterwards (each sim process makes its own root and removes it when empty).
3. Trace conformance, per seed in 1, 7, 11, 42, 1234: `DST_SEED=<n> DST_TRACE_OUT=<dir>/trace-<n>.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`, then `cli.js .scratch/waiter-board/model/mailbox.mjs --trace <dir>/trace-<n>.jsonl` → exit 0.

Limits: a single `DST_SEED=<n>` run without a trace fails the batch-only coverage assertion (`gaveUp=0`); replay a seed with `DST_TRACE_OUT` set. The trace run is one scripted two-try schedule, the same for every seed, read from real SQLite snapshots. The crash faults are handled by the deliverer as ordinary failures (slice-2 FB-5), so they do not yet prove stop-at-boundary crashes; the CLI journey's W4 kills a real process.

## Judge (slice 3)

Synced at `f8e0eff`. Model: `.scratch/waiter-board/model/judge.mjs`; mutants: `.scratch/waiter-board/model/judge-mutants.mjs`. Definitions and harms are in `.scratch/waiter-board/ledger.md`:

- **INV-010**: a Waiter ping is judged at most once and stays judged. Harm: the waiter answers the same ping twice.
- **INV-011**: at most one judge session runs per card; an aborted session still running upstream blocks new starts on the host. Harm: two answers race or two bridge sessions overlap.
- **INV-012**: each judgment move posts at most one Chat entry across crashes, retries and re-posts. Harm: duplicate waiter replies.
- **INV-013**: a waiter-authored Chat entry never has a mailbox letter. Harm: the waiter pings itself in a loop.
- **INV-014**: a ping labelled replied has a judged `ping_answer` and its reply entry in `board.db`. Harm: the label says answered but no answer shows.
- **INV-015**: a decide after the deadline or a moved hold changes nothing. Harm: a late answer lands after not answered.
- **PRG-003**: while the board runs, each ping on a live card can still end replied or not answered. Harm: a ping thinks forever.

Run from the repo root. Set `cli=F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js` (or the C: path above if present), and export `TMP` and `TEMP` to the same fresh private directory before running sims.

1. Model: `node "$cli" .scratch/waiter-board/model/judge.mjs` → 8,724 states, 20,992 transitions, depth 16, all seven properties pass. `node "$cli" .scratch/waiter-board/model/judge.mjs --mutants .scratch/waiter-board/model/judge-mutants.mjs` → 9/9 killed.
2. Sweep: `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts` → 0 violations; `after-hold` and `after-session-start` 334 each; `after-judgment-commit`, `after-reply-post` and `before-mark-posted` 333 each; all 11 fault counters 200 each; `busyBursts=666`, `midSessionPings=1332`. No `tkitchen-judge-sim-*` path left. Replay a failing sweep seed with `DST_SEED=<n> pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts` and leave `DST_TRACE_OUT` unset so the sweep schedule runs.
3. Trace conformance, per seed in 1, 7, 11, 42, 1234: `DST_SEED=<n> DST_TRACE_OUT=<dir>/trace-<n>.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts`, then `node "$cli" .scratch/waiter-board/model/judge.mjs --trace <trace>` for the base file, plus its `.failure.jsonl`, `.happy.jsonl` and `.restart.jsonl` companions → exits 0; 14, 11, 16 and 9 matched steps respectively.
4. Regression: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts` and `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` → 0 violations each on completed sweeps. The first standalone waiter run aborted in Windows `rmSync` (`ENOTEMPTY`); the unchanged rerun completed with 0 violations.
5. Guard breaks: `pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts -t 'harness catches broken judge guards'` → all nine injected breaks caught by the asserted property.

Limits: the model bounds one card, two pings, two session starts, one crash and one retry. PRG-003 is reachability, not fairness; DST checks quiescence for lost wakes/timers. The sweep uses real SQLite with a virtual clock, scripted judge and injected faults, not a live Pi bridge or HTTP journey. Trace mode runs the same four scripted schedules regardless of `DST_SEED`; it is not a sweep-seed replay.

## Plans (slice 4)

Added at slice 4 indicate (2026-12-06, `4ba334b`). Model: `.scratch/waiter-board/model/plans.mjs` (planning part) and `plans-run.mjs` (running part), mutants `plans-mutants.mjs`, `plans-run-mutants.mjs`; both composed in `waiter-board.mjs`. INV-016..INV-022 and PRG-004 with their harms are R10..R17 in `.scratch/waiter-board/plans/08-a-card-holds-a-plan.md`.

1. Model: `node "$cli" .scratch/waiter-board/model/plans.mjs` → 7,722 states, PASS; `--mutants plans-mutants.mjs` 6/6 killed. `plans-run.mjs` → 42,977 states, PASS; `--mutants plans-run-mutants.mjs` 7/7. Combined `waiter-board.mjs` → 60,546 states, PASS; `--mutants waiter-board-mutants.mjs` 33/33. No dead branch, full mutant coverage (model fixed at slice 4 indicate, D-2). Each part checks the properties it can break: INV-016, INV-019 in the draft part; INV-018, INV-021 in the run part.
2. Sweep (real SQLite, private `TMP`/`TEMP`): `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts` → 0 violations, crash points after-begin / before-commit / after-commit each > 0 (2,807 / 2,710 / 2,799 at `4ba334b`), about 230 s.
3. Replay: `DST_SEED=42` twice → identical summary.
4. Agreement: `pnpm exec vitest run modules/plans` → 87/87; `brain-agreement.test.ts` runs act/stepAct on every one of the 7,703 states in `modules/plans/tests/fixtures/model-states.json` (re-export with `.scratch/waiter-board/model/plans-states.mjs` when the model changes).
5. Probes: `node .scratch/waiter-board/evidence/slice-4-probes/p<n>.ts` → exit 0 when the rule holds (see `feedback-slice-4.md` for each probe's rule).

Limits: no trace export yet (slice 4 FB-11), so model-to-code trace conformance does not run; the sweep runs commands serially and does not race the two connections (FB-10).

## Plans move by themselves (slice 5)

Added at slice 5 indicate (2026-12-09, `25e3c58`); updated at re-verify (2026-12-10, `166824f`, D79). Model: `.scratch/waiter-board/model/plans-move.mjs`, mutants `plans-move-mutants.mjs`, composed in `waiter-board.mjs`. INV-023..INV-028 and PRG-005 with their harms are in `.scratch/waiter-board/ledger.md` (Ticket 09) and `plans/09-plans-move-by-themselves.md`. Harm: a duplicate work row after a crash, a leaked token or step hold, a cross-plan call, a judge woken wrongly or never.

1. Model: `node "$cli" .scratch/waiter-board/model/plans-move.mjs` → 113 states, PASS, no dead branch; `--mutants plans-move-mutants.mjs` 8/8. Combined `waiter-board.mjs` → 60,659 states, PASS; `--mutants waiter-board-mutants.mjs` 41/41 killed. Do not bypass the coverage gate.
2. Sweep (private `TMP`/`TEMP` outside the git checkout): `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` → 0 violations, every batch coverage counter > 0, about 480 s. Regression: `DST_SEEDS=300` for `sim/plans.sim.ts` and `sim/judge.sim.ts`.
3. Trace conformance, per seed in 1, 7, 11, 42, 1234: `DST_SEED=<n> DST_TRACE_OUT=<dir>/trace-<n>.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts -t end-to-end`, then `node "$cli" .scratch/waiter-board/model/plans-move.mjs --trace <file>` → exit 0 (13, 11, 10, 10 and 18 steps at `166824f`). Seed 42 twice gives byte-identical JSONL.
4. Probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p<n>.ts` → exit 0 when the rule holds (rules in `feedback-slice-5.md`).

Limits: one plan, one cross-plan attempt, one crash and one active run in the model. The DST uses real SQLite and a fake launcher, not a live terminal or Pi. The five traces never hit `workerFinishConcern`. Replacement of a failed verifier run is modelled only while `runId < 3` (D79). A single seed without `-t end-to-end` fails the batch-only coverage assertions (`concurrentRounds=0`); that is not a clean replay.

## Coverage record

Synced at `f0d0db5`: `modules/{identities,cards,chat,live,board-http}/lib/**`, `sim/board.sim.ts`, `sim/runner/board-runner.ts`, `sim/doubles/sim-board-stores.ts`, `sim/oracles/board-invariants.ts`. Synced at `bb13570` (slice 2): `modules/waiter/lib/**`, `modules/triggers/lib/adapters/store.ts`, `sim/waiter.sim.ts`, `sim/runner/waiter-runner.ts`, `sim/faults/kitchen-faults.ts`, `sim/faults/crash.ts`. Synced at `f8e0eff` (slice 3): `modules/judge/lib/**`, `modules/triggers/lib/adapters/store.ts`, `sim/judge.sim.ts`, `sim/runner/judge-*.ts`. Synced at `4ba334b` (slice 4): `modules/plans/lib/**`, `sim/plans.sim.ts`, `sim/runner/plans-*.ts`. Synced at `25e3c58` (slice 5): `modules/{dispatcher,router}/lib/**`, `modules/board-http/lib/adapters/tk-*.ts`, `modules/judge/lib/plan-*.ts`, `modules/plans/lib/adapters/plan-work-*.ts`, `sim/plans-move.sim.ts`, `sim/runner/plans-move-*.ts`, `sim/runner/plans-dispatch-*.ts`. Rerun this skill when any of them changes.
