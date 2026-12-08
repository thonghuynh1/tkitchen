# Handoff: eng28 (Issue 28 — PlanRouter, Judge Outbox, Board Wiring, and DST)

Written from actual worktree state at `F:\MyWork\worktrees\tkitchen\tstack-f46e0df7` (branch `tstack-f46e0df7`, `HEAD` at `eb64cb3`).

## Overall Slice 5 State

- **qa25**: pass (`a1d5066a`)
- **qa26**: pass (`536f187`)
- **qa27**: pass (`eb64cb34`)
- **eng28**: implementation written and targeted unit/integration/300-seed DST/trace checks passing in the worktree (uncommitted); full `pnpm run check` gate and commit remain.
- **qa28**: pending

## 1. What Issue 28 Asks For

Source: `F:/MyWork/tkitchen/.scratch/waiter-board/issues/28-plan-router-judge-outbox-and-board-wiring.md` (Slice 5, Step 4 `plan-router-and-judge-wiring`, decisions `D72`–`D77`, invariants `INV-023`..`INV-027` + `PRG-005`).

1. **Judge plan moves & durable outbox (`modules/judge`, D74, INV-025)**: Accept the 7 judge plan moves (`plan`, `revise`, `replan`, `instruct`, `rework`, `question`, `answer`), validate them with `checkMoves(planState, moves, "judge")` inside `decide` and `JudgeRouter`, commit `judge_session` (`post_result IS NULL` pending) + `ping_answer` in `KitchenStore`, replay committed plan moves idempotently into `SqlitePlanStore` (`requested_by = sessionId` + `plan_work_one_open`) on commit and on restart (before starting new judges or mechanical transitions), post Waiter replies, mark posted, and wake `Dispatcher`. Keep `modules/judge/lib/router.ts` ≤ 800 lines.
2. **PlanRouter (`modules/router`, D75, INV-027, PRG-005)**: Create `modules/router` exporting `PlanRouter`. Run `advanceMechanical(planId)` first on every `"dispatcher"` Trigger and every `/v1/tk/*` write (`verify`, `submit`, `review`, `implement`, `close`) with 0 judge calls and wake `Dispatcher`. On a `"dispatcher"` Trigger, hand to `JudgeRouter` when `outcome` is `"failed"` or `"concern"`, verify recorded `not_ready`, review recorded `changes_requested`, or planner finished cleanly with a new open question; otherwise post one idempotent short Waiter status note (by `runId`, no mailbox letter) and record a `"router"` Disposition in `KitchenStore`. Export from root `index.ts` and register in `docs/MODULES.md`.
3. **Board wiring (`modules/cli`, D76)**: Wire `SqlitePlanStore`, loopback-only `startTkServer` (`127.0.0.1:0`), `Dispatcher` (`LocalTerminalPiLauncher` + `TKITCHEN_MAX_RUNS` default 3), `PlanRouter`, and `JudgeRouter` into `tkitchen board` (`run.ts`), and shut all of them down cleanly on close.
4. **Formal DST & trace conformance (`sim/plans-move.sim.ts`, D77)**: Complete `sim/plans-move.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + empty temp root) covering `INV-023`..`INV-027` + `PRG-005`, passing `DST_SEEDS=300`, and exporting `DST_TRACE_OUT` that passes `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js F:/MyWork/tkitchen/.scratch/waiter-board/model/plans-move.mjs --trace <file>`.
5. **Gate**: Full `pnpm run check` exits 0 (`RESULT: PASS`) and commit through Lefthook.

## 2. Current Worktree State

- **Branch**: `tstack-f46e0df7`
- **HEAD**: `eb64cb3` (`fix(dispatcher): launch visible Windows pwsh via Start-Process and strengthen DST (issue 27 QA)`)
- **Commits added by eng28**: none yet (all changes are unstaged/untracked in the working tree; no partial commits).
- **Modified files**:
  - `docs/MODULES.md` (registered `router` module, removed "no `run.ts` wiring yet" notes on `plans` and `dispatcher`)
  - `index.ts` (re-exported `modules/router/index.ts` and `modules/router/adapters.ts`)
  - `modules/plans/lib/contract.ts`, `modules/plans/lib/adapters/sqlite-plan-store.ts` (added `loadState(planId): PlanState | null`)
  - `modules/triggers/lib/disposition.ts`, `modules/triggers/index.ts`, `modules/triggers/lib/adapters/store.ts` (added `RouterDisposition`, `unhandledDispatcherTriggers()`, `eligibleDispatcherTriggers()`, and filtered `pingAnswers()` by `WHERE event.source = 'board'`)
  - `modules/judge/index.ts`, `modules/judge/lib/contract.ts`, `modules/judge/lib/moves.ts`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/router.ts` (790 lines, ≤ 800), `modules/judge/lib/adapters/pi-judge.ts`
  - `modules/cli/adapters.ts`, `modules/cli/lib/adapters/board-judge.ts`, `modules/cli/lib/adapters/run.ts`
  - `sim/plans-move.sim.ts`
- **Untracked new files**:
  - `modules/judge/lib/plan-outbox.ts`
  - `modules/judge/tests/plan-moves-outbox.test.ts`
  - `modules/router/{index.ts,adapters.ts,lib/contract.ts,lib/plan-router.ts,tests/plan-router.test.ts}`
  - `modules/cli/lib/adapters/board-plans.ts`
  - `modules/cli/tests/board-plans-wiring.test.ts`
  - `sim/runner/plans-move-e2e-runner.ts`
- **Evidence artifact written outside worktree**:
  - `F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl`
- **Soundness**: The uncommitted diff is coherent, modular, and all targeted unit, integration, 300-seed DST, and formal trace checks already pass. Full repo gates (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, full `tests`, full `sim`, `web`) have **not** been run yet, so minor lint/format/knip/context-terms adjustments may surface on the first `pnpm run check` pass.

## 3. Design Decisions and Why

1. **Reuse Slice 3 `judge_session.post_result IS NULL` as the pending outbox state (`modules/judge/lib/plan-outbox.ts`)**: Preserves `KitchenStore` schema v2 without migration and keeps all Slice 3 judge tests and `sim/judge.sim.ts` untouched. `replayPlanMoves` runs inside `postReplies` (both on commit and on `JudgeRouter.start()` `replayUnposted`) BEFORE `markPosted`, with deterministic `judgeWorkId(sessionId, moveIndex)` + `requestedBy = sessionId`, and wakes `Dispatcher` in a `finally` block per `CODING_STANDARDS.md`.
2. **Keep `modules/judge/lib/router.ts` ≤ 800 lines (currently 790)**: Moved plan-move replay, trigger batching (`groupTriggersByCard`), disposition building (`buildSessionDispositions`), and chat-move posting (`postChatMoves`) into `modules/judge/lib/plan-outbox.ts`.
3. **Durable handoff from `PlanRouter` to `JudgeRouter` via `RouterDisposition`**: `PlanRouter` writes a `"router"` Disposition (`outcome: "handed_to_judge"`) in `KitchenStore` and wakes `JudgeRouter` in `finally`. `KitchenStore.eligibleDispatcherTriggers()` selects `"dispatcher"` triggers with `router` disposition `handed_to_judge` and no `ping_answer` row, so `JudgeRouter` batches them with `@waiter` pings under `judge_hold` and survives restarts. `KitchenStore.pingAnswers()` now filters `WHERE event.source = 'board'` so dispatcher rows in `ping_answer` do not fail `parseTriggerMeta("board", ...)`.
4. **Optional `JudgeStore.eligibleDispatcherTriggers?` and `JudgeRouterDeps.plans?`**: Preserves 100% backward compatibility with existing Slice 3 tests and simulation doubles.
5. **Extracted `startBoardPlanRuntime` into `modules/cli/lib/adapters/board-plans.ts`**: Keeps `run.ts` focused and allows `modules/cli/tests/board-plans-wiring.test.ts` to test the exact production wiring (real `SqlitePlanStore`, `KitchenStore`, loopback `startTkServer`, `Dispatcher`, `PlanRouter`, `JudgeRouter`) with a fake `RunLauncher` and `JudgeRunner`.
6. **Integrated `DST_TRACE_OUT` with `scripts/dst-trace-reporter.ts`**: `sim/plans-move.sim.ts` sets `ctx.task.meta.dstTrace` on the end-to-end test so `vitest.sim.config.ts`'s trace reporter writes the JSONL cleanly without custom file writes.

## 4. What Remains, In Order

1. **Run `pnpm run check` (or job-by-job: `lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `tests`, `sim`, `web`)** and fix any diagnostics (watch especially `local/context-terms` avoid-words, `oxfmt` formatting, `knip` unused exports, `oxlint` strict rules, and `structure` 800-line / no-clock-outside-adapters rules).
2. **Re-run the required Slice 5 verification commands** after any fixes:
   - `$env:DST_SEEDS="300"; pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts`
   - `$env:DST_SEED="1"; $env:DST_TRACE_OUT="F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl"; pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` (verify running the whole file without `-t` works cleanly with `DST_TRACE_OUT`)
   - `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js F:/MyWork/tkitchen/.scratch/waiter-board/model/plans-move.mjs --trace F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl`
3. **Record checks via `worker.ts run-check -- pnpm run check`** (gated repo requirement before `worker.ts complete`).
4. **Commit all implementation files through Lefthook** (never `--no-verify`).
5. **Re-run `worker.ts run-check -- pnpm run check` at final `HEAD`** so the proven check matches `HEAD`, write concise verification evidence under `F:/MyWork/tkitchen/.verification-evidence/eng28/`, check inbox, and call `worker.ts complete`.

## 5. Checks and Tests Already Run (with Exact Results)

- `modules/judge` existing suite (46 tests across 6 files): **PASS** (`46 passed`, `router.ts` = 790 lines).
- `pnpm exec vitest run modules/judge/tests/plan-moves-outbox.test.ts modules/router/tests/plan-router.test.ts`: **PASS** (`5 passed` in 388ms).
- `pnpm exec vitest run modules/cli/tests/board-plans-wiring.test.ts`: **PASS** (`1 passed` in 99ms — verified loopback `127.0.0.1:<port>`, judge outbox -> `SqlitePlanStore` -> `Dispatcher` -> `tkServer` -> `PlanRouter` mechanical verifier queue with 0 extra judge calls, clean Waiter note, and clean teardown).
- Trace conformance (`DST_SEED=1`, `DST_TRACE_OUT=F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl`, `sim/plans-move.sim.ts -t "end-to-end DST"` + `cli.js plans-move.mjs --trace`): **PASS** (`1 run(s), 13 steps, action coverage 12/14 (86%), 10/12 non-self-loop transitions`).
- 300-seed sweep (`DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts`): **PASS** (`7 passed` in 47.21s):
  - `plans-move DST: seeds=300 violations=0`
  - `plans-move dispatcher DST: seeds=300 violations=0 {"capReached":542,"concurrentRounds":957,"finishedClean":322,"finishedConcern":349,"killed":352,"launchFailures":163,"restarts":965}`
  - `plans-move e2e DST: seeds=300 violations=0 {"cleanFlow":16,"concernFlow":52,"crashRecovered":295,"crossPlanRejected":172,"killRecovered":192,"staleRejected":235}`

## 6. Blockers and Risks

- **No hard blockers.** All core implementation and Slice 5 formal/DST proofs are already green.
- **Lint/Knip/Format pass not yet run**: `pnpm run check` may flag formatting (`oxfmt`), unused exports (`knip` — e.g. check if `modules/router/index.ts` or `modules/judge/index.ts` exports anything unused or if `modules/cli/adapters.ts` exports need adjusting), `oxlint` rules (e.g. `no-magic-numbers`, explicit return types, `local/context-terms` avoid-words like `result`/`event`/`worker`/`message`/`target`/`parent`/`sync`/`channel`), or `tsconfig` strictness (`exactOptionalPropertyTypes` / `noUncheckedIndexedAccess`).
- **Pre-existing `sim/plans-move.sim.ts` when `DST_TRACE_OUT` is set without `-t`**: In `sim/plans-move.sim.ts`, only the `end-to-end DST` test populates `ctx.task.meta.dstTrace`, so running the whole file with `DST_TRACE_OUT` should emit 1 trace; verify that the earlier tests do not interfere and that `DST_SEED=1` finishes quickly.
- **Line budgets**: `modules/judge/lib/router.ts` is at 790/800 lines and `modules/triggers/lib/adapters/store.ts` is at 744/800 lines. Keep any follow-up edits inside those limits.
- **Handoff commit note**: `.scratch/waiter-board/handoff-eng28.md` follows the repo's `.scratch/waiter-board/captain-handoff-*.md` convention. The implementation diff itself remains uncommitted in the working tree until `pnpm run check` is green.
