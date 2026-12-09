---
repo: F:/MyWork/tkitchen
slice: 5
parent_tickets: [09-plans-move-by-themselves]
covers_decisions: [D72, D73, D74, D75, D76, D77]
status: closed (QA passed at 1761d47)
blocked_by: [25-work-store-and-dispatcher-triggers, 26-loopback-tk-api-and-cli, 27-dispatcher-and-local-terminal-pi-launcher]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 5
- Plan: `.scratch/waiter-board/plans/09-plans-move-by-themselves.md` → Step 4 `plan-router-and-judge-wiring`
- Originating ticket: `.scratch/waiter-board/wayfinder/09-plans-move-by-themselves.md#slice-5--plans-move-by-themselves`

## What to build

Create `modules/router` (`PlanRouter`: mechanical-first `advanceMechanical` + `"dispatcher"` Trigger routing to clean chat note or `JudgeRouter`), extend `modules/judge` to validate and replay plan moves through Slice 3's durable `judge_session.post_outcome` outbox, wire `SqlitePlanStore` + loopback `startTkServer` + `Dispatcher` + `PlanRouter` + `JudgeRouter` into `tkitchen board` (`run.ts`), and complete `sim/plans-move.sim.ts` with full `INV-023..INV-027` + `PRG-005` sweeps and `DST_TRACE_OUT` conformance against `.scratch/waiter-board/model/plans-move.mjs`.

Covers `09-plans-move-by-themselves/R1`, `R6`, `R10 (INV-025)`, `R12 (INV-027, PRG-005)` and completes AC1–AC5 of `brief.md`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D74**: `KitchenStore` and `SqlitePlanStore` stay on separate SQLite connections (preserving D50). Extend `modules/judge/lib/moves.ts` (and a new sibling helper `modules/judge/lib/plan-outbox.ts` so `modules/judge/lib/router.ts` stays ≤ 800 lines) to accept judge plan moves (`plan`, `revise`, `replan`, `instruct`, `rework`, `question`, `answer`) validated by `checkMoves(planState, moves, "judge")` inside `decide`. Commit `judge_session` (`post_outcome = 'pending'`) + `ping_answer` in `KitchenStore`, then replay committed plan moves idempotently into `SqlitePlanStore` (`requested_by = judgeSessionId` + `plan_work_one_open`) and post Waiter replies on commit and on restart (before starting new judges or mechanical transitions on that card), then mark `post_outcome = 'done'` and wake `Dispatcher`.
- **D75**: `PlanRouter` (`modules/router`) runs `advanceMechanical(planId)` first (on every `"dispatcher"` Trigger and on every `/v1/tk/*` write): while `nextActions(plan)` has a `takenBy === "router"` action (`verify`, `submit`, `review`, `implement`, `close`), apply it directly or queue a `plan_work` row with **zero** judge calls and wake `Dispatcher`. Then for a `"dispatcher"` Trigger:
  - if `outcome` is `"failed"` or `"concern"`, OR verify/review recorded `not_ready`/`changes_requested`, OR a planner finished cleanly with a new open question → hand the Trigger to `JudgeRouter` (batched under `judge_hold`);
  - otherwise → post one idempotent short Waiter status note to card chat (idempotent by `runId`, never creating a mailbox letter) and record a `router` Disposition in `KitchenStore`.
- **D76 / Wiring (`run.ts`)**: `runBoard` opens `SqlitePlanStore` on `kitchen.db`, starts the loopback-only `startTkServer` (`127.0.0.1:0`), creates `Dispatcher` (with `LocalTerminalPiLauncher` + `MAX_RUNS` from `TKITCHEN_MAX_RUNS` default 3) and `PlanRouter`, wires `onWrite` → `PlanRouter.onPlanWrite` + `Dispatcher.wake()`, wires `Dispatcher.onTrigger` → `PlanRouter.wake()`, wires `JudgeRouter` outbox replay → `SqlitePlanStore` + `Dispatcher.wake()`, and shuts all four down cleanly on board close.
- **D77 / Proof**: Complete `sim/plans-move.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + cleanup) covering `INV-023..INV-027` and `PRG-005` across crash points (between `judge_session` commit and `plan_work` replay, during running worker, on startup sweep, concurrent rounds, stale/cross-plan tokens), plus `DST_TRACE_OUT` export that conforms to `.scratch/waiter-board/model/plans-move.mjs`.
- **Global constraints**: Export `modules/router` from root `index.ts` and list it in `docs/MODULES.md`. Keep every file ≤ 800 lines. Avoid `_Avoid_` words (`worker`, `result`, `event`, `handler`, `message`, `target`, `parent`, `sync`, `channel`).

### Files

- `modules/router/{index.ts,adapters.ts}`, `modules/router/lib/{contract.ts,plan-router.ts}`, `modules/router/tests/plan-router.test.ts`.
- `modules/judge/lib/{moves.ts,plan-outbox.ts,router.ts}`, `modules/judge/tests/plan-moves-outbox.test.ts`.
- `modules/cli/lib/adapters/{board-judge.ts,run.ts}`, `modules/cli/tests/board-plans-wiring.test.ts`.
- Root `index.ts`, `docs/MODULES.md`.
- `sim/plans-move.sim.ts`.

## Acceptance criteria

- [x] `@waiter` on a card with a plan validates judge plan moves via `checkMoves`, commits `judge_session` (`pending`), replays into `plan_work` idempotently, and wakes `Dispatcher`; crashing right after `judge_session` commit and restarting still produces exactly 1 `plan_work` row and 1 chat reply (`INV-025`).
- [x] `PlanRouter` executes `verify` after planner save, `submit` after verifier `ready`, `review` after `ready_for_review`, `implement` after hand-over, and `close` when all steps settle with **0 judge calls**, posting one idempotent short Waiter note per clean run (`INV-027`).
- [x] `PlanRouter` wakes `JudgeRouter` when a run ends `failed`, with `--concern`, with verify `not_ready` / review `changes_requested`, or when a planner finishes cleanly leaving a new open question (`PRG-005`).
- [x] `tkitchen board` wires `SqlitePlanStore`, loopback `startTkServer`, `Dispatcher`, `PlanRouter`, and `JudgeRouter` together cleanly and tears all of them down on close; `modules/judge/lib/router.ts` stays ≤ 800 lines.
- [x] `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` passes with 0 failures and empty temp root, holding `INV-023..INV-027` and `PRG-005`; `DST_SEED=1 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-plans-move.jsonl` passes `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/plans-move.mjs --trace .scratch/waiter-board/model/dst-trace-plans-move.jsonl`.
- [x] Full `pnpm run check` exits 0 with `RESULT: PASS`.

## Status update (eng28 gate run, 2026-12-09)

Implementation landed in `637d81d`. This gate run re-verified it at HEAD on this machine and fixed the one failure found.

- Format gate root cause: this worktree sits under `C:/GitRepos/`, whose parent `.editorconfig` sets `end_of_line = crlf` for TS/JS. The repo had no pin, so oxfmt inherited CRLF and flagged 388 LF files (repo `.gitattributes` mandates `eol=lf`). Fix: pin `"endOfLine": "lf"` in `.oxfmtrc.json` (schema: overrides `.editorconfig`). The remaining 15 flagged files held CRLF in the working copy only; `git restore` rewrote them LF with no content diff. No lint, seam, tsconfig or test was loosened.
- `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts`: 7 passed, `violations=0` on all three DSTs, counters identical to the handoff, no `tkitchen-plans-move*` temp leftovers. Log: `C:/Hackathon/tkitchen/.verification-evidence/eng28/dst300.log`.
- Trace: `DST_SEED=1 DST_TRACE_OUT=C:/Hackathon/tkitchen/.verification-evidence/eng28/dst-trace-plans-move.jsonl` via the end-to-end DST test, then `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/plans-move.mjs --trace <file>` (the F:/ path above is stale on this machine): `Trace conformance PASS: plans-move (1 run(s), 13 steps, action coverage 12/14 (86%), 10/12 non-self-loop transitions)`. A whole-file single-seed run fails only the batch coverage assertion (`launchFailures=0`), the same known limit the formal skill records for the other sims.
- Line budgets: `modules/judge/lib/router.ts` 796 lines, `modules/triggers/lib/adapters/store.ts` 767 lines. Both under 800.
- First full `pnpm run check` at HEAD: `RESULT: FAIL (format, sim)`. Format is fixed above. Sim failed on `sim/plans.sim.ts` test timeout (300 s) while the 300-seed sweep ran concurrently on the same machine. The final full check runs alone via `worker.ts run-check` at the committed HEAD. Its verdict and HEAD SHA are recorded in `C:/Hackathon/tkitchen/.verification-evidence/eng28/evidence.md`. The last AC stays unticked here for qa28 to confirm.

## QA review at beefd86

Verdict: fail; issue remains open. A clean planner finish with only an already-escalated open question wakes JudgeRouter again instead of posting its Waiter note (D75). The crash-boundary probe, 300-seed sweep, filtered seed-1 trace, board teardown, two timeout checks, and pinned full gate passed. See `C:/Hackathon/tkitchen/.verification-evidence/qa28/verdict.md`.

## QA re-review at 29f2bd4

Verdict: fail; issue remains open. The repair distinguishes questions already open at claim time, but a question opened after the planner's clean finish and before Dispatcher announces it still wakes JudgeRouter and suppresses the Waiter note (D75). All pinned gates and the regression checks passed. See `C:/Hackathon/tkitchen/.verification-evidence/qa28-r2/verdict.md`.

## QA re-review at 1761d47

Verdict: pass. The previously failing SQLite and Dispatcher probe now posts one Waiter note with no judge wake when the only open question was created after clean finish. The during-run case still wakes the judge. All regression checks and pinned gates passed. See `C:/Hackathon/tkitchen/.verification-evidence/qa28-r3/verdict.md`.
