# Plans move by themselves

Status: consumed by to-slice-tasks (2026-12-08) into issues 25–28, slice 5
Source: ticket [`09-plans-move-by-themselves.md`](../wayfinder/09-plans-move-by-themselves.md) + owner brief [`brief.md`](../brief.md) (plan runner phase 3, `my-home/docs/plan-runner/current-stack-plan.md` 4.5, 4.6, 4.8)
Size: deliveries=1 modules=6 contract=y
Verification profile: model+dst

Map decisions relied on: map: D8 (board per host), map: D13 (one Host owner), map: D31 (the waiter is the card's judge), map: D33–D38 (judge store, outbox, waiter replies), map: D49 (plan runner phases 2–5 on this map), map: D50–D67, D70–D71 (plan store, `nextActions`, `checkMoves`, `plan_work` placeholder). Evidence: [grounding.md](../grounding.md) "Ticket 09 delta" & GROUND-032..035.

## Summary

Plans now move on their own on the local host without Docker. `@waiter` on a card with a plan commits judge plan moves through Slice 3's durable outbox and replays them idempotently into `plan_work`. A new `Dispatcher` station runs rounds (`follow → release → finish → start`, up to `MAX_RUNS = 3`) behind a swappable launcher port (`LocalTerminalPiLauncher` opening a visible `pwsh` terminal running interactive `pi` with a per-run SHA-256-hashed `RUN_TOKEN`). Worker CLI verbs (`tkitchen plan|work|question|step`) talk over a separate loopback-only internal HTTP listener (`127.0.0.1:0`, `/v1/tk/plans/:planId/...`, never exposed on the public Cloudflare Tunnel port). Finished runs emit a `"dispatcher"` Trigger (`run-finished:<runId>`); a new `PlanRouter` advances mechanical `nextActions` first with zero judge calls and wakes `JudgeRouter` only on failure, `--concern`, verify/review findings, or a planner's new open question.

## Spec

- R1 (AC1, D74): `@waiter` on a card with a plan validates judge plan moves (`plan`, `revise`, `replan`, `instruct`, `rework`, `question`, `answer`) with `checkMoves`, commits `judge_session` (`post_outcome = 'pending'`) + `ping_answer` in `KitchenStore`, and replays plan moves idempotently into `SqlitePlanStore` (`plan_work` keyed by `requested_by = judgeSessionId` + `plan_work_one_open` unique index) on commit and on restart before new judges or mechanical transitions run on that card.
- R2 (AC5, D72): Work runs without Docker behind one swappable port (`RunLauncher`: `startRun` / `checkRun`) so Docker containers can replace only the adapter later. The local adapter spawns a visible `pwsh` terminal window running interactive `pi` with `WORK_ID`, `TK_URL`, and `TK_RUN_TOKEN` in env (`--session-dir`, `--tools`, prompt) and records the wrapper OS PID on `plan_run`. Calling `tkitchen work finish` marks the run finished immediately even if the interactive window stays open; if the PID dies before finish, `follow` marks the run failed, revokes its token, releases holds, and emits a failure Trigger.
- R3 (AC4, D73, D76): `tkitchen board` opens a separate loopback-only internal HTTP listener (`127.0.0.1:0`, never exposed via `--public-url` Cloudflare Tunnel) serving `/v1/tk/plans/:planId/...`. The dispatcher mints a 32-byte random `RUN_TOKEN` and stores only `sha256(RUN_TOKEN)` on `plan_run` scoped to `(work_id, plan_id, role, step_key)`. Every request checks `sha256(Bearer rawToken)` against an active `plan_run` (`401` if missing/revoked) and `route planId === token.plan_id` + role/step scope (`403` on mismatch), writes through `SqlitePlanStore`, and wakes `PlanRouter` and `Dispatcher` immediately.
- R4 (AC4, D73): CLI verbs `tkitchen plan load|checkout|save`, `tkitchen question ...`, `tkitchen work start|finish [--concern <text>]`, and `tkitchen step ...` read `TK_URL` and `TK_RUN_TOKEN`, call `/v1/tk/plans/:planId/...`, output JSON, and exit non-zero on error.
- R5 (AC2, D75): Add Trigger source `"dispatcher"` (`id = sha256("dispatcher-run-finished\0" + runId)`, `threads: ["board:<cardId>"]`, `meta: { cardId, planId, workId, runId, role, stepKey, outcome, concern? }`) in `modules/triggers`. `tkitchen notices` and `tkitchen export` keep filtering `source = 'git'` and remain unchanged.
- R6 (AC2, AC3, D75): `PlanRouter` runs an idempotent `advanceMechanical(planId)` pass first (on every `"dispatcher"` Trigger and after plan writes): while `nextActions(plan)` lists a `takenBy: "router"` action (`verify`, `submit`, `review`, `implement`, `close`), apply it directly or queue a `plan_work` row with zero judge calls. For a `"dispatcher"` Trigger, if outcome is `failed` or `concern`, or verify/review recorded `not_ready`/`changes_requested`, or a planner left a new open question, hand the Trigger to `JudgeRouter` (batched under `judge_hold`); otherwise post one idempotent short Waiter status note to card chat and record a router Disposition.
- R7 (AC1, AC4, D76): On `tkitchen board` startup, a clean-slate sweep marks any pre-crash `starting`/`running` `plan_run` as `failed`, revokes its token, releases its step hold, and emits a `"dispatcher"` failure Trigger. `Dispatcher` runs `follow → release → finish → start` on a 1-minute timer and on immediate `wake()`, claiming `requested → starting` via compare-and-set up to `MAX_RUNS = 3` default (configurable via `TKITCHEN_MAX_RUNS`). `plan_work` rejects `resume_from` on `verifier` and `reviewer` roles (INV-020).
- R8 (INV-023): Active runs never exceed `MAX_RUNS` and never go negative. — harm: two terminals run the same work item or the host spawns past `MAX_RUNS`.
- R9 (INV-024): A revoked `RUN_TOKEN` or cross-plan route call is never accepted by `/v1/tk/plans/:planId/...`. — harm: a finished, crashed, or cross-plan run mutates another plan or writes after ending.
- R10 (INV-025): A committed judge work move produces at most one open work row across crashes and outbox replays. — harm: crashing between `judge_session` commit and `plan_work` replay duplicates or loses work.
- R11 (INV-026): Every ended or failed run has its token revoked and its step hold released. — harm: a dead run leaves a zombie hold that blocks the plan forever.
- R12 (INV-027, PRG-005): Mechanical transitions never wake a judge session and `run-finished:<runId>` is emitted at most once; every committed judge work request eventually reaches `pending_approval` or wakes the judge on concern/failure. — harm: mechanical steps waste judge calls or work gets stuck/dropped.

## Global constraints

- `docs/MODULES.md` Rules: pure `lib/` (only `node:crypto` among Node built-ins), Node code only in `lib/adapters/`, no raw `Date.now()`/`Math.random()`/`randomUUID()` outside adapters, 800 lines per file, entries only, new modules exported from root `index.ts` and listed in `docs/MODULES.md`.
- `CODING_STANDARDS.md` applies; `local/context-terms` forbids every `CONTEXT.md` _Avoid_ word in code identifiers (`worker`, `result`, `event`, `handler`, `message`, `target`, `parent`, `sync`, `channel`, `job_ticket`, `execution_record`, `scheduler_daemon`, `plan_controller`). Use `RunLauncher`, `RunOutcome`, `Dispatcher`, `PlanRouter`, `WorkRequest`, `WorkRun` in code!
- `modules/judge/lib/router.ts` is currently 798/800 lines: extract plan-move outbox replay into a sibling helper file under `modules/judge/lib/` rather than growing `router.ts` past 800 lines.
- No Docker on this machine; `tkitchen board` stays single-host local (`D8`, `D13`), existing `kitchen.db` upgrades in place without data loss (`plan_schema` v1 → v2 adds `plan_run`).

## Affected modules

- `modules/plans`: `plan_schema` v2 (`plan_run` table), work & run store methods, token hashing & scope checks, `resume_from` guard.
- `modules/triggers`: `"dispatcher"` Trigger source (`DispatcherTrigger`, `RunFinishedMeta`, `runFinishedTriggerId`, `parseTriggerMeta`).
- `modules/dispatcher` (new): `RunLauncher` port, `LocalTerminalPiLauncher` adapter (`pwsh` + `pi` + PID), `Dispatcher` station (`startupSweep`, `round`, `wake`).
- `modules/router` (new): `PlanRouter` (`advanceMechanical`, `"dispatcher"` Trigger handling, clean-finish chat note + Disposition, escalation to `JudgeRouter`).
- `modules/judge`: extend `moves.ts` + outbox replay helper for plan moves (`checkMoves` + idempotent `plan_work` replay).
- `modules/board-http`: separate loopback-only internal HTTP server (`startTkServer`, `127.0.0.1:0`, `/v1/tk/plans/:planId/...`).
- `modules/cli`: `plan | work | question | step` CLI verbs (`parse.ts`, client adapter) + `runBoard` wiring in `run.ts`.
- `sim/`: `plans-move.sim.ts` (real temp-dir SQLite DST + `DST_TRACE_OUT` conformance to `.scratch/waiter-board/model/plans-move.mjs`).
- Root `index.ts` & `docs/MODULES.md`: export and list `modules/dispatcher` and `modules/router`.

## Database changes

`SqlitePlanStore` upgrades `plan_schema` v1 → v2 in one `BEGIN IMMEDIATE` transaction (idempotent, `PRAGMA user_version` untouched):

- `plan_work` (existing placeholder from Slice 4, unchanged columns + `plan_work_one_open` unique index).
- `plan_run (id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES plan_work(id), plan_id TEXT NOT NULL, role TEXT NOT NULL, step_key TEXT, token_hash TEXT NOT NULL UNIQUE, handle TEXT, status TEXT NOT NULL CHECK (status IN ('starting','running','finished','failed')), outcome TEXT CHECK (outcome IN ('clean','concern','failed')), concern TEXT, session_file TEXT, started_at TEXT NOT NULL, ended_at TEXT, trigger_emitted_at TEXT)` + index on `(work_id)` and `(status)`.

## Steps

### Step 1 — `work-store-and-triggers` (Walking skeleton: yes)
- Implement `plan_schema` v2 (`plan_run`) and work/run lifecycle methods in `modules/plans` (`enqueueWork`, `claimNextWork` CAS up to `MAX_RUNS`, `authenticateRunToken`, `startRun`, `finishRun`, `failOrphanedRuns`, `markTriggerEmitted`, `resume_from` fresh-eyes guard).
- Add `"dispatcher"` Trigger source to `modules/triggers` (`DispatcherTrigger`, `RunFinishedMeta`, `runFinishedTriggerId`, `parseTriggerMeta`, store read/write) while keeping `tkitchen notices` and `tkitchen export` git-only.
- Stand up `sim/plans-move.sim.ts` minimal real-SQLite DST harness (temp dir + strict close + cleanup) covering `INV-023`, `INV-024`, `INV-026`.
- **Tests:** unit tests for `plan_work`/`plan_run` transitions, token hash/scope rejection, `resume_from` rejection on verifier/reviewer, `"dispatcher"` Trigger round-trip + git-only reader isolation, and seeded DST run.

### Step 2 — `tk-api-and-cli` (depends on: `work-store-and-triggers`)
- Implement `startTkServer` in `modules/board-http` bound strictly to `127.0.0.1:0` serving `/v1/tk/plans/:planId/{work/start,work/finish,plan/load,plan/checkout,plan/save,question/add,question/answer,step/update,step/validate}` with `sha256(Bearer rawToken)` auth, `route planId === token.plan_id`, role/step scope checks, and `onWrite` wake hook.
- Add `tkitchen plan|work|question|step` CLI verbs in `modules/cli` calling `TK_URL` with `TK_RUN_TOKEN`, printing JSON, and returning clean exit codes.
- **Tests:** HTTP integration tests (200 happy paths, 401 missing/revoked token, 403 cross-plan/wrong-role/wrong-step, wake hook fired), CLI parser + end-to-end CLI-to-loopback-server tests.

### Step 3 — `dispatcher-and-runner` (depends on: `work-store-and-triggers`, `tk-api-and-cli`)
- Create `modules/dispatcher` (`RunLauncher` port, `LocalTerminalPiLauncher` spawning visible `pwsh` + interactive `pi` + OS PID, and `Dispatcher` with startup clean-slate sweep, `follow → release → finish → start` round, `MAX_RUNS = 3` default via `TKITCHEN_MAX_RUNS`, 1-minute timer + immediate `wake()`, idempotent `"dispatcher"` Trigger emission).
- Export `modules/dispatcher` from root `index.ts` and register in `docs/MODULES.md`.
- Extend `sim/plans-move.sim.ts` with `FakeRunLauncher` (killed PID, concurrent rounds, clean-slate restart) verifying `INV-023`, `INV-026`, `PRG-005`.
- **Tests:** `Dispatcher` unit tests (concurrent rounds CAS, `MAX_RUNS` cap, killed PID hold release, startup sweep), `LocalTerminalPiLauncher` command-building + mock-process tests, DST seeds.

### Step 4 — `plan-router-and-judge-wiring` (depends on: `work-store-and-triggers`, `tk-api-and-cli`, `dispatcher-and-runner`)
- Create `modules/router` (`PlanRouter`: `advanceMechanical(planId)`, `"dispatcher"` Trigger routing — mechanical first with 0 judge calls, clean finish 1-line idempotent Waiter chat note + router Disposition, failure/concern/findings/new open question → `JudgeRouter`). Export from root `index.ts` and register in `docs/MODULES.md`.
- Extend `modules/judge` (`moves.ts` + new sibling outbox-replay helper, keeping `router.ts` ≤ 800 lines) so `decide` validates plan moves via `checkMoves`, commits `judge_session` (`pending`), and replays into `plan_work` idempotently on commit and restart.
- Wire `SqlitePlanStore`, `startTkServer`, `Dispatcher`, `PlanRouter`, and `JudgeRouter` into `tkitchen board` (`modules/cli/lib/adapters/run.ts`).
- Complete `sim/plans-move.sim.ts` covering `INV-023..INV-027` + `PRG-005` + `DST_TRACE_OUT` trace conformance against `.scratch/waiter-board/model/plans-move.mjs`, and pass full `pnpm run check`.
- **Tests:** `PlanRouter` mechanical-vs-judge tests, judge outbox crash-replay integration test, `runBoard` wiring test, `DST_SEEDS=300` sweep + `--trace` conformance, `pnpm run check`.
