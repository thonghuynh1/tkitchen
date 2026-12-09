# Handoff: eng28 (Issue 28 — PlanRouter, Judge Outbox, Board Wiring, and DST)

Written from actual worktree state at `F:\MyWork\worktrees\tkitchen\tstack-f46e0df7` (branch `tstack-f46e0df7`, pushed to `origin/feature/waiter-slice-5`).

## Overall Slice 5 State

- **qa25**: pass (`a1d5066a`)
- **qa26**: pass (`536f187`)
- **qa27**: pass (`eb64cb34`)
- **eng28**: implementation committed cleanly through Lefthook (`637d81d`), all static gates (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `web`) + targeted unit/integration/DST/trace conformance checks passing, pushed to `origin/feature/waiter-slice-5`. Full `worker.ts run-check -- pnpm run check` and `worker.ts complete` remain before `qa28`.
- **qa28**: pending

## 1. What Issue 28 Asks For

Source: `F:/MyWork/tkitchen/.scratch/waiter-board/issues/28-plan-router-judge-outbox-and-board-wiring.md` (Slice 5, Step 4 `plan-router-and-judge-wiring`, decisions `D72`–`D77`, invariants `INV-023`..`INV-027` + `PRG-005`).

1. **Judge plan moves & durable outbox (`modules/judge`, D74, INV-025)**: Accept the 7 judge plan moves (`plan`, `revise`, `replan`, `instruct`, `rework`, `question`, `answer`), validate them with `checkMoves(planState, moves, "judge")` inside `decide` and `JudgeRouter`, commit `judge_session` (`post_result IS NULL` pending) + `ping_answer` in `KitchenStore`, replay committed plan moves idempotently into `SqlitePlanStore` (`requested_by = sessionId` + `plan_work_one_open`) on commit and on restart (before starting new judges or mechanical transitions), post Waiter replies, mark posted, and wake `Dispatcher`. Keep `modules/judge/lib/router.ts` ≤ 800 lines.
2. **PlanRouter (`modules/router`, D75, INV-027, PRG-005)**: Create `modules/router` exporting `PlanRouter`. Run `advanceMechanical(planId)` first on every `"dispatcher"` Trigger and every `/v1/tk/*` write (`verify`, `submit`, `review`, `implement`, `close`) with 0 judge calls and wake `Dispatcher`. On a `"dispatcher"` Trigger, hand to `JudgeRouter` when `outcome` is `"failed"` or `"concern"`, verify recorded `not_ready`, review recorded `changes_requested`, or planner finished cleanly with a new open question; otherwise post one idempotent short Waiter status note (by `runId`, no mailbox letter) and record a `"router"` Disposition in `KitchenStore`. Export from root `index.ts` and register in `docs/MODULES.md`.
3. **Board wiring (`modules/cli`, D76)**: Wire `SqlitePlanStore`, loopback-only `startTkServer` (`127.0.0.1:0`), `Dispatcher` (`LocalTerminalPiLauncher` + `TKITCHEN_MAX_RUNS` default 3), `PlanRouter`, and `JudgeRouter` into `tkitchen board` (`run.ts`), and shut all of them down cleanly on close.
4. **Formal DST & trace conformance (`sim/plans-move.sim.ts`, D77)**: Complete `sim/plans-move.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + empty temp root) covering `INV-023`..`INV-027` + `PRG-005`, passing `DST_SEEDS=300`, and exporting `DST_TRACE_OUT` that passes `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js F:/MyWork/tkitchen/.scratch/waiter-board/model/plans-move.mjs --trace <file>`.
5. **Gate**: Full `pnpm run check` exits 0 (`RESULT: PASS`) and commit through Lefthook.

## 2. Current Worktree State

- **Branch**: `tstack-f46e0df7` (pushed to `origin/feature/waiter-slice-5`, fast-forward from `90d0c87`)
- **Commits added by eng28**:
  - `44917ae` (`docs(waiter-board): add eng28 handoff for issue 28`)
  - `637d81d` (`feat(router,judge,cli): add PlanRouter, judge plan-move outbox, board wiring, and e2e DST (issue 28)`)
  - Plus this handoff update commit.
- **Working tree**: clean (`git status` empty, nothing uncommitted).
- **Soundness**: Every static gate (`pnpm lint`, `pnpm types`, `pnpm seams`, `pnpm verify:structure`, `pnpm knip`, `pnpm format:check`, `pnpm run check --job=canaries`, `pnpm run check --job=web`) passed with 0 errors and Lefthook pre-commit hook passed cleanly on `637d81d`. All new unit/integration tests and the `DST_SEED=1` formal trace conformance against `plans-move.mjs` passed on `637d81d`.

## 3. Design Decisions and Why

1. **Reuse Slice 3 `judge_session.post_result IS NULL` as the pending outbox state (`modules/judge/lib/plan-outbox.ts`)**: Preserves `KitchenStore` schema v2 without migration and keeps all Slice 3 judge tests and `sim/judge.sim.ts` untouched. `replayPlanMoves` runs inside `postReplies` (both on commit and on `JudgeRouter.start()` `replayUnposted`) BEFORE `markPosted`, with deterministic `judgeWorkId(sessionId, moveIndex)` + `requestedBy = sessionId`, and wakes `Dispatcher` in a `finally` block per `CODING_STANDARDS.md`.
2. **Keep `modules/judge/lib/router.ts` ≤ 800 lines (currently 790)**: Moved plan-move replay, trigger batching (`groupTriggersByCard`), disposition building (`buildSessionDispositions`), and chat-move posting (`postChatMoves`) into `modules/judge/lib/plan-outbox.ts`.
3. **Durable handoff from `PlanRouter` to `JudgeRouter` via `RouterDisposition`**: `PlanRouter` writes a `"router"` Disposition (`outcome: "handed_to_judge"`) in `KitchenStore` and wakes `JudgeRouter` in `finally`. `KitchenStore.eligibleDispatcherTriggers()` selects `"dispatcher"` triggers with `router` disposition `handed_to_judge` and no `ping_answer` row, so `JudgeRouter` batches them with `@waiter` pings under `judge_hold` and survives restarts. `KitchenStore.pingAnswers()` now filters `WHERE event.source = 'board'` so dispatcher rows in `ping_answer` do not fail `parseTriggerMeta("board", ...)`.
4. **Optional `JudgeStore.eligibleDispatcherTriggers?` and `JudgeRouterDeps.plans?`**: Preserves 100% backward compatibility with existing Slice 3 tests and simulation doubles.
5. **Extracted `startBoardPlanRuntime` into `modules/cli/lib/adapters/board-plans.ts`**: Keeps `run.ts` focused and allows `modules/cli/tests/board-plans-wiring.test.ts` to test the exact production wiring (real `SqlitePlanStore`, `KitchenStore`, loopback `startTkServer`, `Dispatcher`, `PlanRouter`, `JudgeRouter`) with a fake `RunLauncher` and `JudgeRunner`.
6. **Integrated `DST_TRACE_OUT` with `scripts/dst-trace-reporter.ts`**: `sim/plans-move.sim.ts` sets `ctx.task.meta.dstTrace` on the end-to-end test so `vitest.sim.config.ts`'s trace reporter writes the JSONL cleanly without custom file writes.

## 4. What Remains, In Order

1. **Run the full repo gate via `worker.ts run-check -- pnpm run check`** at `HEAD` so the gated repo records a proven `RESULT: PASS` across all 10 steps (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `tests`, `sim`, `web`).
2. **Re-run the 300-seed `plans-move` DST sweep** on `637d81d`:
   - `$env:DST_SEEDS="300"; pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts`
   - `$env:DST_SEED="1"; $env:DST_TRACE_OUT="F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl"; pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts`
   - `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js F:/MyWork/tkitchen/.scratch/waiter-board/model/plans-move.mjs --trace F:/MyWork/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl`
3. **Write final completion evidence** under `F:/MyWork/tkitchen/.verification-evidence/eng28/`, check inbox, and call `worker.ts complete` so `qa28` can run.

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

- **No hard blockers.** All static gates (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `web`), Lefthook, targeted unit/integration tests, and formal trace conformance are green on `637d81d`.
- **Full `pnpm run check` (full `tests` + full `sim` in one run)** has not yet been executed via `worker.ts run-check`; run it before calling `worker.ts complete`.
- **Line budgets**: `modules/judge/lib/router.ts` is at 796/800 lines and `modules/triggers/lib/adapters/store.ts` is at 767/800 lines. Keep any follow-up edits inside those limits.

## 7. Merge of feature/waiter-board (m28)

- Merge commit `0f49ffb` (parents `48e016b` slice 5 and `e4d2c95` waiter-board perf), through Lefthook.
- Conflicts: issues 25 and 27 (kept closed status and the slice-5 status note, added waiter-board's checked criteria and QA review notes; 28 untouched and open), plus two code hunks approved by the captain as the union of both sides: `sqlite-plan-store.ts` imports and `plans-storage.ts` exports. The slice-5 `snapshots(dbPath)` helper was dropped because every caller already uses the Reader-based `snapshot`/`runsSnapshot` after the auto-merge.
- Integration: `e4d2c95` statement caching (`prepareStatement`, per-connection) and slice 5's `retryBusy` plus the uncached `plan-work-store.ts` paths do not share statements. No code fix was needed beyond the dead helper.
- Full `pnpm run check` at the merge: `RESULT: PASS` (3m41s). `brain-agreement.test.ts` 63.1s (timeout 180s). `sim/plans.sim.ts` 37.7s (timeout 300s). No timeouts, config untouched.
- `DST_SEEDS=300 sim/plans-move.sim.ts`: 7 passed, `violations=0` on all three sweeps. `DST_SEED=1` trace conformance against `plans-move.mjs`: PASS (13 steps, 12/14 actions).
- Line budgets: `router.ts` 796, `store.ts` 767.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/eng28/` (`merge-summary.md` and logs).

## 8. Repair round 1 (qa28 D75 finding)

- Finding: `PlanRouter` woke the judge for any clean planner finish while the plan had *any* open question, so a question that was already open before the run (and already escalated) woke the judge again and posted no Waiter note.
- Fix: `plan_run.questions_at_start` (additive column with idempotent `ALTER` migration, `INTEGER NOT NULL DEFAULT 0`) records the highest question number when `claimNextWork` creates the run. `WorkRun.questionsAtStart` exposes it. `PlanRouter` looks the run up with `plans.listRuns` and treats a planner finish as escalating only when an open question numbered above `questionsAtStart` exists. A trigger whose run row cannot be found keeps the old conservative behaviour (any open question escalates).
- Tests: `modules/router/tests/plan-router-questions.test.ts` covers the old-question note and the new-question handoff through real `claimNextWork` runs. The router test helpers moved to `plan-router-fixture.ts` to stay under the file-size lint.
- Note for re-review: a probe that inserts a `"dispatcher"` Trigger without a claimed run cannot tell old from new and still escalates; drive the run through `enqueueWork` + `claimNextWork` as the new tests do.

## 9. Repair round 2 (qa28-r2 D75 window finding)

- Finding: a question opened after the planner run finished but before the Dispatcher announced it still woke the judge, because round 1 recorded only a lower bound.
- Fix: `plan_run.questions_at_end` (nullable, additive `ALTER` migration beside `questions_at_start`) is written in the same `UPDATE` as `finishRun`. `WorkRun.questionsAtEnd` exposes it. A planner finish now escalates only for an open question numbered in `(questionsAtStart, questionsAtEnd]`. A missing run row or an unfinished run (no end bound) keeps the conservative behaviour.
- Tests: `plan-router-questions.test.ts` now has three cases: question before the run (note), during the run (judge), after the run ended (note). QA's `routing-window.mjs` passes all three orderings against this tree.
