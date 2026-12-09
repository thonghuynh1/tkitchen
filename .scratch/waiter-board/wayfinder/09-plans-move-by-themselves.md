# Plans move by themselves

Type: grilling
Status: resolved
Blocked by: 08 (user order D49; the router and dispatcher read the plan store's rows — resolved and accepted as Slice 4)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Plan runner phase 3, sections 4.5, 4.6 and 4.8 (`my-home/docs/plan-runner/current-stack-plan.md`); charted by D49 (user, 2026-12-04: phases 2, 3, 4, 5 in order on this map).

## Question

How do plans move without a person: the `tk plan` / `tk work` / `tk question` / `tk step` verbs with run tokens, the router's mechanical transitions (verify after save, submit after Ready, review after ready-for-review, close when all steps settle), the judge's moves that request work, the work table and its executor, and the dispatcher round (follow, release, finish, start)?

- **Workers without containers.** The container spike (phase 0) is deferred and this machine has no Docker. What runs a work row meanwhile: a local headless Pi in a fresh worktree, a fake worker that only writes "done", or nothing until Docker. `startWorker(work)` stays the one seam (4.1 rule 3).
- **The "worker finished" Trigger** and how it re-enters the router built in slice 3.

## Slice when resolved

`@waiter` on a card with a plan leads to exactly one work row, a worker runs it, and its "worker finished" result reaches the card, with a host crash in between still giving one row.

## Resolution (2026-12-08, D72–D77)

- **Workers without Docker (D72):** Behind one swappable `WorkerRunner` port (`startWorker`, `checkWorker`), `LocalTerminalPiRunner` spawns a visible `pwsh` terminal window running interactive `pi` (`WORK_ID`, `TK_URL`, `TK_RUN_TOKEN`) and records its OS PID. Calling `tk work finish` ends the run immediately; closing/killing the terminal before finish is detected by `follow`, which marks the run failed, revokes the token, releases holds, and emits a failure Trigger.
- **Worker CLI & loopback API (D73, D76):** `tkitchen plan|work|question|step` verbs talk over HTTP to a separate loopback-only internal listener (`127.0.0.1:0`, never exposed on the Cloudflare Tunnel port) at `/v1/tk/plans/:planId/...`. The dispatcher mints a 32-byte random `RUN_TOKEN`, stores only `sha256(RUN_TOKEN)` on `plan_run`, checks active token + `route planId === token.plan_id` + role/step scope (`401`/`403`), and wakes the router/dispatcher immediately on writes.
- **Crash-safe judge work moves (D74):** `KitchenStore` and `SqlitePlanStore` remain on separate connections; Slice 3's durable `judge_session.post_outcome` outbox replays committed plan moves idempotently into `plan_work` (keyed by `judgeSessionId` + `plan_work_one_open`) on commit and on restart.
- **`"dispatcher"` Trigger & `PlanRouter` (D75):** New Trigger source `"dispatcher"` (`id: "run-finished:<runId>"`, `threads: ["board:<cardId>"]`; `tkitchen export` and `notices` already filter `source = 'git'`). `PlanRouter` runs `advanceMechanical(plan)` first (verify/submit/review/implement/close with zero judge calls), wakes `JudgeRouter` on failure, `--concern`, `not_ready`/`changes_requested` findings, or a planner's new open question, and otherwise posts one idempotent short Waiter status note.
- **Clean-slate restart & concurrency (D76):** On `tkitchen board` restart, pre-crash `starting`/`running` runs are marked `failed`, tokens revoked, holds released, and failure Triggers emitted. Default `MAX_RUNS = 3` concurrent worker terminals across cards (`TKITCHEN_MAX_RUNS`); `resume_from` rejected on `verifier` and `reviewer`.
- **Proof (D77):** `model+dst` — `plans-move.mjs` + `plans-move-mutants.mjs` (7/7 killed) wired into `waiter-board.mjs` (27 INV, 5 PRG, PASS), plus `sim/plans-move.sim.ts` on real SQLite.

## Slice outcomes

### Slice 5 — Plans move by themselves

- Cut: 2026-12-08
- Base: `F:/MyWork/tkitchen` @ `7879b8348654e3d75c05eac8d7fe9fdc1909346a` (planning/model/CONTEXT.md updates in working tree)
- Delivery status: Planned — implementation and `/indicate` pending
- Intent: Let plans on waiter-board cards run and advance automatically on a local Windows host without Docker, while keeping worker execution swappable for containers later and staying crash-safe.
- Expected end result: `@waiter` on a card with a plan queues at most one work row even across crashes; a visible `pwsh` + interactive `pi` terminal runs it (up to `MAX_RUNS = 3` across cards) using token-gated loopback CLI verbs; mechanical steps (`verify`, `submit`, `review`, `implement`, `close`) advance with zero judge calls; and failures, concerns, findings, or new open questions wake the card's judge.
- In this slice: `plan_run` schema v2 & work/run store (`25`), `"dispatcher"` Trigger source (`25`), loopback-only `/v1/tk/plans/:planId/...` server with `sha256(RUN_TOKEN)` + `tkitchen plan|work|question|step` CLI (`26`), `modules/dispatcher` with `RunLauncher` / `LocalTerminalPiLauncher` + clean-slate startup sweep (`27`), `modules/router` (`PlanRouter`) + `modules/judge` plan-move outbox replay + `tkitchen board` wiring + `sim/plans-move.sim.ts` (`28`).
- Not in this slice: Docker containers and image build (deferred; rewired later), full agent role guides and long-chat digests (Ticket 10), Board UI for plans and Work DAG panel (Tickets 11 / 06), GitHub PR watcher and comment loop (Phase 6).
- Decisions: [09-plans-move-by-themselves.md](09-plans-move-by-themselves.md) (D72–D77), [brief.md](../brief.md), [ledger.md](../ledger.md).
- Tasks:
  - [25-work-store-and-dispatcher-triggers.md](../issues/25-work-store-and-dispatcher-triggers.md)
  - [26-loopback-tk-api-and-cli.md](../issues/26-loopback-tk-api-and-cli.md)
  - [27-dispatcher-and-local-terminal-pi-launcher.md](../issues/27-dispatcher-and-local-terminal-pi-launcher.md)
  - [28-plan-router-judge-outbox-and-board-wiring.md](../issues/28-plan-router-judge-outbox-and-board-wiring.md)
- Verification feature: [.verification-skills/verify-tkitchen/features/waiter-board.md](../../../.verification-skills/verify-tkitchen/features/waiter-board.md) (Drive scenario 9: P1–P5)

```gherkin
Feature: Plans move by themselves on the waiter board

  Scenario: @waiter on a card with a plan queues at most one work row across a host crash
    Given card 42 has a draft plan and someone pings "@waiter plan this"
    When the judge commits [plan, reply] and the host crashes before plan_work is written, then restarts
    Then exactly one planner work row is queued and one chat reply is posted

  Scenario: Worker runs in a local PowerShell terminal via loopback token-gated CLI
    Given a queued planner work row for plan A
    When the dispatcher starts it, the worker calls `tkitchen work start`, `plan save`, and `work finish`
    Then requests succeed on loopback `/v1/tk/plans/planA/...`, cross-plan requests return 403, and after finish the token returns 401

  Scenario: Mechanical steps advance with zero judge calls
    Given a verifier marks rev 1 ready and calls `tkitchen work finish`
    When the dispatcher emits the "run-finished" Trigger
    Then PlanRouter submits the plan (draft -> pending_approval) with zero judge calls and posts one short Waiter note

  Scenario: Killed terminal, concern, findings, or new open question wakes the judge
    Given a running worker whose terminal is closed mid-run (or finishes with --concern, findings, or an open question)
    When the dispatcher follows the exit and emits the "run-finished" Trigger
    Then its token is revoked, its step hold is released, and JudgeRouter wakes to decide the next move on card 42

  Scenario: Host restart cleans up pre-crash runs and git-only readers stay untouched
    Given a worker was running before `tkitchen board` crashed
    When `tkitchen board` starts up again
    Then pre-crash runs are marked failed with holds released and failure Triggers emitted, and `tkitchen notices` / `tkitchen export` remain unchanged
```

- Scenario coverage:
  - `@waiter` outbox crash replay → `28-plan-router-judge-outbox-and-board-wiring.md`
  - Loopback token-gated CLI & local terminal Pi → `25`, `26`, `27`
  - Mechanical steps with zero judge calls → `25`, `28`
  - Killed terminal / concern / findings / open question wakes judge → `27`, `28`
  - Host restart cleanup & git-only readers → `25`, `27`, `28`
- Indicate outcome (accepted 2026-12-10 at `166824f`; [journal](../journal.md#slice-5--plans-move-by-themselves), [verification](../verification-slice-5.md), [feedback](../feedback-slice-5.md)):
  - @waiter queues at most one work row across a host crash: **Delivered**.
  - Worker runs via loopback, token-gated CLI: **Delivered** at Tier 2 (D78); real-CLI drive past loopback isolation deferred to ticket 11 / issue 21.
  - Mechanical steps advance with zero judge calls: **Delivered** (replacement work per D75; model D79).
  - Killed terminal, concern, findings or open question wakes the judge: **Delivered** at Tier 2 (D78).
  - Host restart cleans up pre-crash runs: **Delivered**.
