# Slice 5 feedback

Report: [Slice 5 verification](verification-slice-5.md) · Map: [map](map.md)

> Fix sessions change product code and tests only. Set `Status:` to exactly `fixed` or `ticketed`; never write **Verified**. A fix that needs a change to a formal model, its property or coverage hashes, a test's asserted behavior, a probe, an acceptance criterion, the contract, or the ledger goes back to indicate as a decision item instead of being made.

Probes live in `.scratch/waiter-board/evidence/slice-5-probes/`. Run each from the repo root with `node <probe>` and a private `TMP`/`TEMP` (outside the git checkout). Exit 0 means the rule holds. At `25e3c58`, all of them exit 1 at their rule assertion. Jev's raw answers are in `evidence/slice-5-probes/jev-triage-1.md`.

Standard checks for every item: `pnpm run check` → `RESULT: PASS`; `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` → 0 violations.

## FB-1 — A verifier verdict without a seen revision is accepted
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If a verifier reads revision 1 and the planner then saves revision 2, the verifier's "ready" (or "not ready") lands on revision 2, which nobody checked, and the plan can be sent for approval on that basis.
- Said: —
- Finding: Spec (c) + State Bugs 1: `modules/board-http/lib/adapters/tk-step-ops.ts:84` falls back to the current revision when `rev` is missing or malformed, so the stale check at `modules/plans/lib/plan-moves.ts:241` passes; `tkitchen step validate` without `--rev` sends no revision.
- Expected: D70. A plan validation (`ready` and `not_ready`) is accepted only with an explicit, well-formed revision equal to the current one. A missing, malformed or stale revision returns 4xx and causes no write, no wake and no submit. The CLI refuses `step validate` without `--rev`.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p1.ts` → exit 0 (covers omitted, string, fractional and stale rev for both verdicts over real HTTP, plus the CLI without `--rev`).
- Must not break: `pnpm exec vitest run modules/board-http modules/cli modules/plans`; an explicit current-rev verdict still validates; a reviewer's step verdicts, which carry no plan revision, are unchanged.
- Proof: `s5-p1.ts`, exit 1 at `25e3c58`.
- Scenario: Mechanical steps advance with zero judge calls (P2)
- Worth fixing: fix-now 0.98 (fix 0.99 / ticket 0.01 / residual 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p1 exit 1 at 25e3c58 → exit 0. Must-not-break: vitest modules/board-http modules/cli modules/plans pass (new: tk-validate-rev.test.ts, parse-tk.test.ts); an explicit current-rev verdict validates; reviewer verdicts carry no revision and are unchanged. DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df.
- Fix: 5ba4158: step validate for ready/not_ready needs a whole-number rev (400 when missing or malformed, 409 when stale, nothing written or woken); the CLI refuses a plan verdict without --rev.
- Verified: s5-p1 exit 0 (evidence/slice-5-reverify/probe-p1.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-2 — A replacement implementer cannot take over rework
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If a reviewer asks for changes, the new implementer the Waiter sends can start but can never begin the fixes, so the plan stalls.
- Said: —
- Finding: Spec (c) + State Bugs 2: finish clears the hold (`modules/plans/lib/adapters/plan-work-store.ts:148-150`); `modules/board-http/lib/adapters/tk-work-ops.ts:21` claims holds only for `pending` steps; `modules/plans/lib/step-moves.ts:118-119` requires the holder to rework.
- Expected: R1/R11. A fresh or resumed implementer rework run atomically gets the hold on its `changes_requested` step at `work start`, and can move it to `in_progress`; competing holders are still refused.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p2.ts` → exit 0 (fresh and resumed rework over real HTTP).
- Must not break: `pnpm exec vitest run modules/board-http modules/plans modules/dispatcher`; first implementer and reviewer hold claims; hold release on finish and on a killed run.
- Proof: `s5-p2.ts`, exit 1 at `25e3c58` (`work start` 200 with no holder; `step update rework` 409).
- Scenario: Killed terminal, concern, findings or open question wakes the judge (P3 follow-through)
- Worth fixing: fix-now 0.97 (0.98 / 0.02 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p2 exit 1 at 25e3c58 → exit 0 (fresh and resumed). Must-not-break: vitest modules/board-http modules/plans modules/dispatcher pass (new: tk-rework-hold.test.ts, step-moves tests: first-implementer and reviewer holds, release on finish, a held step refused to a second session). DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df. Note: step start now also takes an unheld changes_requested step (status unchanged).
- Fix: 28a9c7a: start takes an unheld changes_requested step; the holder then moves it with rework.
- Verified: s5-p2 exit 0 (evidence/slice-5-reverify/probe-p2.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-3 — Released or failed work is never replaced by the router
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If an implementer releases its step or a run fails, the to-do list says "start an implementer (or reviewer)" but no worker is ever queued, so the card sits idle.
- Said: —
- Finding: Spec (c) + State Bugs 3: `modules/router/lib/routing.ts:25` keys work by plan/role/step/revision, and `modules/plans/lib/adapters/plan-work-rows.ts:187` / `plan-work-store.ts:67-90` match finished rows with constant `requestedBy: "router"` (`modules/router/lib/mechanical.ts:113`).
- Expected: D75. While `nextActions(plan)` lists a router action and no work is open for it, a mechanical pass queues exactly one row for it, even if earlier work for the same step and revision has finished. Repeated or concurrent passes while work is open queue nothing.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p3.ts` → exit 0 (implementer release, implementer failure, reviewer failure, repeat pass while open).
- Must not break: `pnpm exec vitest run modules/router modules/plans`; zero judge calls on mechanical passes; a failed run still hands over to the judge; `sim/plans-move.sim.ts` sweep.
- Proof: `s5-p3.ts`, exit 1 at `25e3c58`.
- Scenario: Mechanical steps advance with zero judge calls (P2)
- Worth fixing: fix-now 0.82 (0.88 / 0.12 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p3 exit 1 at 25e3c58 → exit 0 (all three scenarios, repeat pass queues nothing). Must-not-break: vitest modules/router modules/plans pass (new: plan-router-replacement.test.ts); zero judge calls on mechanical passes; a failed run still hands over to the judge. DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df. Out of contract: a worker that keeps failing is re-queued on every pass (D75); only the step's release counter caps it.
- Fix: b3ed1fb: router work id and requester carry the attempt number; the router queues nothing while work for the step is open.
- Verified: s5-p3 exit 0 (evidence/slice-5-reverify/probe-p3.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate). The plans-move model does not model the replacement work, so trace conformance for seed 1234 fails from b3ed1fb on: new item FB-14.

## FB-4 — Replaying a judge decision can launch a second worker
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If the Waiter's reply fails to post, or the host restarts, after its decision matched work that was already queued, the retry queues the same work again once that run has finished, and a second worker redoes it.
- Said: —
- Finding: State Bugs 4: `modules/plans/lib/adapters/plan-work-store.ts:65` returns another request's open row without recording this session's match; `modules/judge/lib/plan-outbox.ts:78` treats it as success; `modules/judge/lib/router.ts:748,788` retries the whole outbox; `plan-work-store.ts:73` then inserts.
- Expected: D74 / INV-025. A committed judge plan move yields at most one work row over any number of replays (transient retry or restart), whether its first enqueue inserted or coalesced, and before or after that work finishes. Different judge sessions still queue their own work.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p4.ts` → exit 0 (direct and coalesced, before and after finish, retry and restart; one reply, one judge call).
- Must not break: `pnpm exec vitest run modules/judge modules/plans`; `modules/judge/tests/plan-moves-outbox.test.ts`; `sim/plans-move.sim.ts` and `DST_SEEDS=300 … sim/judge.sim.ts`.
- Proof: `s5-p4.ts`, exit 1 at `25e3c58`.
- Scenario: @waiter queues at most one work row across a host crash (headline)
- Worth fixing: fix-now 0.92 (0.95 / 0.05 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p4 exit 1 at 25e3c58 → exit 0 (all four scenarios). Must-not-break: vitest modules/judge modules/plans pass incl. plan-moves-outbox.test.ts (new: work-replay.test.ts). DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df. Out of contract: plan_work gains a matched_requests column (ALTER TABLE at open, no new table).
- Fix: c16c281: a judge request that coalesced onto another request's open work is remembered on that row, so a replay returns it instead of queueing again.
- Verified: s5-p4 exit 0 (evidence/slice-5-reverify/probe-p4.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-5 — A failed startup replay does not hold back the card
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If replaying the Waiter's last committed decision fails briefly at startup (for example, the database is busy), a new Waiter session and a verifier can already run on that card against a plan the decision has not reached yet.
- Said: —
- Finding: Spec (c): `modules/judge/lib/router.ts:177-181,767-793` schedules a retry on replay error but goes on to drain; `modules/cli/lib/adapters/board-plans.ts:166-168` has no gate for pending outbox entries.
- Expected: D74. While a card has committed plan moves that have not been replayed, no new judge session starts on it and no mechanical transition runs on its plan. Other cards keep moving. After replay succeeds, there is exactly one work row and one reply.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p5.ts` → exit 0.
- Must not break: `pnpm exec vitest run modules/judge modules/cli modules/router`; `DST_SEEDS=300 … sim/judge.sim.ts` and `sim/plans-move.sim.ts`.
- Proof: `s5-p5.ts`, exit 1 at `25e3c58` (`{"early":1,"verifierQueued":true}`).
- Scenario: @waiter queues at most one work row across a host crash
- Worth fixing: fix-now 0.42, low confidence (0.61 / 0.37 / 0.02); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p5 exit 1 at 25e3c58 → exit 0. Must-not-break: vitest modules/judge modules/cli modules/router pass (new: router-replay-hold.test.ts, plan-router-held.test.ts). DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df. Out of contract: the hold covers any committed-but-unposted judgment on the card, and the plan side is told when it lifts (JudgePlans.onReplayed → PlanRouter.onCardReleased, wired in run.ts).
- Fix: edebbfe (with FB-9): the judge starts no session on a card with an unposted judgment; PlanRouter takes isHeld and runs no mechanical pass on a held card; the held pass runs when the replay lands.
- Verified: s5-p5 exit 0 (evidence/slice-5-reverify/probe-p5.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-6 — A worker failure can end with no Waiter reply on the card
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If a worker fails, raises a concern, gets findings or asks a new question, the Waiter can decide what to do next without saying anything on the card, so the owner never learns what happened.
- Said: —
- Finding: Spec (a): `modules/judge/lib/moves.ts:145-166` accepts plan-only decisions; `modules/judge/lib/session-outbox.ts:84-116` marks them `replied` with no chat entry.
- Expected: brief AC3. Every dispatcher handback that wakes the judge (failed run, `--concern`, `not_ready`, `changes_requested`, a new planner question) ends with exactly one visible Waiter entry on the card. It is never consumed as `replied` without one, and replays do not duplicate it.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p6.ts` → exit 0 (all five routes).
- Must not break: `pnpm exec vitest run modules/judge modules/router`; the single short note on a clean run; replies to ordinary `@waiter` pings (D45); `DST_SEEDS=300 … sim/judge.sim.ts`.
- Proof: `s5-p6.ts`, exit 1 at `25e3c58`.
- Scenario: Killed terminal, concern, findings or open question wakes the judge (P3)
- Worth fixing: fix-now 0.97 (0.98 / 0.02 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p6 exit 1 at 25e3c58 → exit 0 (all five routes, one entry each). Must-not-break: vitest modules/judge modules/router pass (new: handback-note.test.ts, handback-visible-entry.test.ts: crash after commit then restart posts one entry); replies to ordinary pings unchanged. DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df.
- Fix: 46302fb: a decision on a handback with no chat move gets one deterministic reply prepended at commit time, so the stored moves, dispositions and replays agree.
- Verified: s5-p6 exit 0 (evidence/slice-5-reverify/probe-p6.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-7 — A worker's finish can crash the board host
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: If anything goes wrong in the automatic next step after a worker calls `tkitchen work finish`, the worker is told "OK" but the board process crashes, and the card shows nothing until a restart.
- Said: —
- Finding: Standards §2: `modules/cli/lib/adapters/board-plans.ts:167-168` skips the dispatcher wake when the mechanical pass throws after a committed worker write; `modules/board-http/lib/adapters/tk-server.ts:148,161` then writes a second response (`ERR_STREAM_WRITE_AFTER_END`, uncaught).
- Expected: CODING_STANDARDS §2, D73/D76. After a committed worker write, the dispatcher is woken even if the mechanical pass throws. Each request gets exactly one HTTP response, and the host never crashes.
- Re-verify probes: `S5_P8_SITE=mechanical node .scratch/waiter-board/evidence/slice-5-probes/s5-p8.ts` → exit 0.
- Must not break: `pnpm exec vitest run modules/board-http modules/cli`; token revoked on finish; one Trigger and one note.
- Proof: `S5_P8_SITE=mechanical s5-p8.ts`, exit 1 at `25e3c58`.
- Scenario: Worker runs via loopback token-gated CLI (P1)
- Worth fixing: fix-now 0.97 (0.98 / 0.02 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Code committed, self-check NOT passed: S5_P8_SITE=mechanical s5-p8.ts still exits 1. The probe runs its marker and mechanical loops before applying S5_P8_SITE, and the mechanical loop asserts injected === 1 (calls of the faulted loadState). A correct fix wakes the dispatcher, after which routing calls loadState twice more, so injected is 3; the same probe also requires one Trigger and one note at that instant, which need those calls. No implementation satisfies both. A copy with only that assertion relaxed to injected >= 1 exits 0 for marker, mechanical and publication, uncaught [] (recreate: see captain-handoff-slice-5-feedback.md). Needs an indicate decision to fix the assertion. vitest modules/board-http modules/cli pass.
- Fix: fda47a7 (with FB-10): onWrite wakes the dispatcher in a finally, logs ordinary errors and rethrows ProcessCrash; the tk server answers once and never writes a second response. Status left open for the probe reason.
- Verified: Probe amended by the user's call on 2026-12-10 ("a fix it"): s5-p8.ts:36 `injected === 1` → `injected >= 1` (the exact count contradicted the probe's own Trigger and note requirement). S5_P8_SITE=mechanical exit 0 at 166824f (evidence/slice-5-reverify/probe-p8fixed-mechanical.log); exit 1 at 25e3c58 with ERR_STREAM_WRITE_AFTER_END and no immediate Trigger (evidence/slice-5-reverify/probe-p8fixed-pre-mechanical.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left.

## FB-8 — A failed marker write delays card updates by up to a minute
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: If the dispatcher cannot record that it announced a finished run, the card's update waits for the next 60-second tick instead of showing at once.
- Said: —
- Finding: Standards §2: `modules/dispatcher/lib/dispatcher.ts:155-169` wakes the router only after the emitted-marker write succeeds.
- Expected: CODING_STANDARDS §2. After a run-finished Trigger is committed, the router is woken even if the marker write fails, and the next tick adds no duplicate Trigger or note.
- Re-verify probes: `S5_P8_SITE=marker node .scratch/waiter-board/evidence/slice-5-probes/s5-p8.ts` → exit 0.
- Must not break: `pnpm exec vitest run modules/dispatcher`; `sim/plans-move.sim.ts` sweep.
- Proof: `S5_P8_SITE=marker s5-p8.ts`, exit 1 at `25e3c58`.
- Scenario: Killed terminal … wakes the judge (P3)
- Worth fixing: fix-now 0.96 (0.97 / 0.03 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Code committed, self-check NOT passed: S5_P8_SITE=marker s5-p8.ts exits 1 only because of the same unsatisfiable mechanical assertion (see FB-7); the marker loop itself passes (immediate and after-timer {triggers 1, notes 1}). vitest modules/dispatcher passes (new: dispatcher-marker.test.ts, fails on the old code).
- Fix: 5cf07dc: the router wake runs in a finally after the emitted-marker write. Status left open for the probe reason.
- Verified: Amended s5-p8 (see FB-7). S5_P8_SITE=marker exit 0 at 166824f (evidence/slice-5-reverify/probe-p8fixed-marker.log); exit 1 at 25e3c58, immediate notes 0 (evidence/slice-5-reverify/probe-p8fixed-pre-marker.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left.

## FB-9 — Work starts before the Waiter's reply is published
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: If publishing the Waiter's reply to live viewers fails, the worker starts anyway and people watching the card don't see the explanation until they reload.
- Said: —
- Finding: Standards §2: `modules/judge/lib/router.ts:748-756` and `modules/judge/lib/plan-outbox.ts:248-250` wake the dispatcher before the reply is published; the 1 s retry does not republish.
- Expected: CODING_STANDARDS §2. Commit, then attempt publication, then wake (in `finally`). Work still launches when publication fails, and work and reply replays stay idempotent.
- Re-verify probes: `S5_P8_SITE=publication node .scratch/waiter-board/evidence/slice-5-probes/s5-p8.ts` → exit 0.
- Must not break: `pnpm exec vitest run modules/judge`; `DST_SEEDS=300 … sim/judge.sim.ts`.
- Proof: `S5_P8_SITE=publication s5-p8.ts`, exit 1 at `25e3c58`.
- Scenario: @waiter queues at most one work row (reply side)
- Worth fixing: fix-now 0.98 (0.99 / 0.01 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Code committed, self-check NOT passed: S5_P8_SITE=publication s5-p8.ts exits 1 only because of the same unsatisfiable mechanical assertion (see FB-7); with it relaxed the publication loop passes (publish attempt, then wake, then launch; work launches when publishing fails). vitest modules/judge passes (new: plan-moves-wake-order.test.ts, fails on the old code); DST_SEEDS=300 sim/judge 0 violations.
- Fix: edebbfe (with FB-5): ReplyPoster posts the reply first and wakes the dispatcher in a finally; replays stay idempotent. Status left open for the probe reason.
- Verified: Amended s5-p8 (see FB-7). S5_P8_SITE=publication exit 0 at 166824f (evidence/slice-5-reverify/probe-p8fixed-publication.log); exit 1 at 25e3c58, wake before publish (evidence/slice-5-reverify/probe-p8fixed-pre-publication.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left.

## FB-10 — Simulated crashes are swallowed at three places
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: No user sees this. Crash simulations at these three places look like ordinary handled errors, so restart recovery there is not really tested.
- Said: —
- Finding: Standards §1: `modules/cli/lib/adapters/board-plans.ts:61` (log), `modules/board-http/lib/adapters/tk-server.ts:160` (HTTP 500), `modules/cli/lib/adapters/tk-client.ts:111` (CLI failure).
- Expected: CODING_STANDARDS §1. The original `ProcessCrash` escapes at every boundary, while ordinary errors keep their logging, HTTP error and CLI exit behavior.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p7.ts` → exit 0.
- Must not break: `pnpm exec vitest run modules/board-http modules/cli`; `sim/plans-move.sim.ts` sweep.
- Proof: `s5-p7.ts`, exit 1 at `25e3c58`.
- Scenario: Host restart cleans up pre-crash runs (proof fidelity)
- Worth fixing: fix-now 0.97 (0.98 / 0.02 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p7 exit 1 at 25e3c58 → exit 0 (board-plans, tk-server, tk-client). Must-not-break: vitest modules/board-http modules/cli pass (new: board-plans-wiring and tk-cli tests); ordinary errors keep their log line, HTTP 500 and exit 1. DST_SEEDS=300 sim/plans-move, sim/judge and sim/plans: 0 violations, no tkitchen-*-sim-* left; `pnpm run check` RESULT: PASS at 769a5df.
- Fix: fda47a7 (with FB-7): the original ProcessCrash is rethrown at the three boundaries.
- Verified: s5-p7 exit 0 (evidence/slice-5-reverify/probe-p7.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-11 — The plans-move simulation hides database close failures
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: No user sees this. A green simulation can hide a database that failed to close.
- Said: —
- Finding: Standards: `sim/runner/plans-move-e2e-board.ts:80-94` discards every `close()` failure (D77, `ledger.md:481`, strict close and cleanup).
- Expected: D77. Every close is attempted, cleanup still runs, and any close failure fails the seed.
- Re-verify probes: `node .scratch/waiter-board/evidence/slice-5-probes/s5-p9.ts` → exit 0.
- Must not break: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` (0 violations, no `tkitchen-*-sim-*` left).
- Proof: `s5-p9.ts`, exit 1 at `25e3c58`.
- Scenario: P5 DST & model conformance
- Worth fixing: fix-now 0.98 (0.99 / 0.01 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Self-check: s5-p9 exit 1 at 25e3c58 → exit 0. Must-not-break: DST_SEEDS=300 sim/plans-move.sim.ts 0 violations, no tkitchen-*-sim-* left (new: sim/plans-move-close.sim.ts, fails on the old code). pnpm run check RESULT: PASS at 769a5df.
- Fix: 769a5df: closeE2eStores attempts all five closes and raises an AggregateError; the runner records a close failure as a seed violation and still runs the cleanup.
- Verified: s5-p9 exit 0 (evidence/slice-5-reverify/probe-p9.log); `pnpm run check` RESULT: PASS at 166824f (evidence/slice-5-reverify/check.log); must-not-break vitest (board-http, cli, plans, router, judge, dispatcher) pass (evidence/slice-5-reverify/vitest-mnb.log); DST_SEEDS=300 plans-move 0 violations (evidence/slice-5-reverify/dst300-plans-move-rerun.log; first run hit a Windows EPERM on seed 10's temp dir, 0 violations on rerun), judge 0, plans 0, plans-move-close pass; no tkitchen-*-sim-* left. Proof exit 1 at 25e3c58 (first indicate).

## FB-12 — The combined design model's mutant gate misses the slice-5 rules
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: indicate
- User impact: No user sees this. The combined design model check fails because none of its broken variants test the new "plans move" rules, so a design change could break those rules there unnoticed.
- Said: —
- Finding: Formal: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/waiter-board.mjs --mutants .scratch/waiter-board/model/waiter-board-mutants.mjs` → exit 1, "modeled properties not targeted by any mutant: INV-023..INV-027, PRG-005" (`evidence/slice-5-formal/combined-mutants.log`).
- Expected: D77. The combined mutant suite targets INV-023..INV-027 and PRG-005, and every mutant is killed. No property, bound or coverage rule is weakened.
- Re-verify probes: the command above → exit 0; `cli.js .scratch/waiter-board/model/plans-move.mjs --mutants .scratch/waiter-board/model/plans-move-mutants.mjs` → 7/7.
- Must not break: `cli.js .scratch/waiter-board/model/waiter-board.mjs` → PASS (60,633 states); trace conformance for seeds 1, 7, 11, 42, 1234.
- Proof: the combined `--mutants` command, exit 1 at `25e3c58`.
- Scenario: P5 DST & model conformance
- Worth fixing: fix-now 0.98 (0.99 / 0.01 / 0); user: fix now, 2026-12-09 ("feel like all this look legit")
- Triage: Note for the fix session: this item edits a model mutants file, a judge file. Per the header rule, it returns to indicate as a decision unless the user allows the fix session to add mutants (no property changes).
- Fix: not started: the user asked the fix session to wrap up; see captain-handoff-slice-5-feedback.md.
- Verified: Fix c1a5cb0 (add-only: plansMove mutants joined to the combined suite; no property, bound or model edited). Combined --mutants exit 0 (evidence/slice-5-reverify/formal-combined-mutants.log); plans-move mutants pass (evidence/slice-5-reverify/formal-pm-mutants.log); waiter-board.mjs PASS (evidence/slice-5-reverify/formal-combined.log); traces conform for seeds 1, 7, 11, 42; seed 1234 fails because of FB-3's code, not this change → FB-14.

## FB-13 — board-plans.ts loads Node built-ins through process.getBuiltinModule
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: No user sees this. The file slipped past the repo's rule that only listed adapters may load Node built-ins, without the documented exception the rule requires.
- Said: "i think we should fix buit let fix it in here" (2026-12-09)
- Finding: Standards: `modules/cli/lib/adapters/board-plans.ts:12-13` used `process.getBuiltinModule("node:path" | "node:process")` to get around `import/no-nodejs-modules` (AGENTS.md, ADR 0006, docs/lint-opt-outs.md list no exception for it).
- Expected: `board-plans.ts` loads no Node built-in, and lint allowances do not go up. Paths and env come from the caller that already may use Node (`run.ts`).
- Re-verify probes: `grep -c getBuiltinModule modules/cli/lib/adapters/board-plans.ts` → 0; `pnpm run check --job=lint` → PASS with no baseline change.
- Must not break: `pnpm exec vitest run modules/cli` (59/59); `pnpm run check` → `RESULT: PASS`.
- Proof: the grep is 1+ at `25e3c58` and 0 after the fix.
- Scenario: none (standards)
- Worth fixing: skipped: user asked to fix it here; user: fix here, 2026-12-09
- Triage: small-fix escape hatch (indicate).
- Fix: uncommitted on `feature/waiter-board`. `board-plans.ts` dropped both `getBuiltinModule` calls; the local-terminal launcher now needs `env` and `sessionRoot` from its caller (`TypeError` otherwise), and env defaults to `{}` for `TKITCHEN_MAX_RUNS`. `run.ts` passes `env: process.env` and `sessionRoot: join(kitchenHome(), "sessions", "runs")`, and `boardChat` reads `process.env` once, so `run.ts` stays at its `no-process-env` baseline of 4. Results: grep 0; lint PASS; `modules/cli` 59/59; full `pnpm run check` RESULT: PASS (first full run had a web-e2e DevTools timeout that passed 12/12 on its own; rerun PASS).
- Verified: grep getBuiltinModule board-plans.ts → 0 (evidence/slice-5-reverify/grep-fb13.log); lint inside `pnpm run check` RESULT: PASS at 166824f, no baseline change (evidence/slice-5-reverify/check.log); vitest modules/cli pass.

## FB-14 — The plans-move model rejects the replacement work FB-3 added
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: indicate
- Follows: FB-3
- User impact: No user sees this. The design model still says a failed verifier run leaves its work failed, while the code (per D75) queues a replacement, so the model check no longer matches the code on that path.
- Said: —
- Finding: Formal: trace conformance, seed 1234: `routerHandleTrigger` at step 17 gives runStatus none / workStatus requested where `.scratch/waiter-board/model/plans-move.mjs:166` expects failed (evidence/slice-5-reverify/trace-1234-formal.log). PASS at 28a9c7a, FAIL from b3ed1fb (FB-3) on.
- Expected: D77 + D75. The model says what the code does: on a failed (or released) run, the router wakes the judge and also queues one replacement for the step while none is open. Traces conform for seeds 1, 7, 11, 42 and 1234, and no INV/PRG is weakened.
- Re-verify probes: `node <cli> .scratch/waiter-board/model/plans-move.mjs --trace <trace-1234.jsonl>` → PASS (trace from `DST_SEED=1234 DST_TRACE_OUT=… vitest … sim/plans-move.sim.ts -t end-to-end`); `--mutants plans-move-mutants.mjs` all killed, plus one mutant that drops the replacement.
- Must not break: `waiter-board.mjs` PASS; combined `--mutants` exit 0; traces for seeds 1, 7, 11, 42.
- Proof: the seed-1234 trace check, FAIL at 166824f.
- Scenario: P5 DST & model conformance
- Options: (a) update the model to D75 (model edit, needs your OK) [recommended]; (b) roll FB-3 back and ticket replacement work; (c) accept as residual with the gap named in the proof limits.
- Worth fixing: skipped: user picked option (a); user: "FB-14 A and accept it", 2026-12-10
- Triage: fixed in indicate (model edit approved by the user, recorded as D79).
- Fix: `plans-move.mjs`: `routerHandleTrigger` on a failed verifier run wakes the judge and requests a replacement while `runId < MAX_ATTEMPTS` (3); new INV-028; `plans-move-mutants.mjs` adds a mutant that drops the replacement. No existing property, bound or action edited.
- Verified: seed-1234 trace conformance PASS (evidence/slice-5-reverify/fb14-trace-1234.log; FAIL before, evidence/slice-5-reverify/trace-1234-formal.log); traces 1, 7, 11, 42 PASS; plans-move PASS 113 states; plans-move mutants 8/8 killed; waiter-board.mjs PASS 60,659 states; combined --mutants 41/41 killed (evidence/slice-5-reverify/fb14-*.log).

## D-1 — Real-CLI drive of P1–P4 is blocked: accept the integration tier, or add seams now?
- Status: resolved — user: "accept D-1" (2026-12-09) → option (a), recorded as D78 in ledger.md; seams commented on ticket 11, real-model run stays with issue 21
- Source: indicate
- User impact: Nobody can yet drive "@waiter → plan → worker → judge" end to end through the real `tkitchen board` without a real model. Every real-CLI drive stops at "no waiter on this host".
- Finding: `plans-move.mjs` journey: P1 loopback isolation PASS on the real CLI; P1–P4 past that point BLOCKED. Missing: a scripted judge for `tkitchen board` (`modules/cli/lib/adapters/board-judge.ts:42`), a headless worker-launcher override on the CLI (`board-plans.ts:86-94`), and owner plan lifecycle verbs (`run.ts:341-356`; approve/hand-over UI is ticket 11).
- Options: (a) accept Tier 2 integration proof for P1–P4 (13 + 5 + 25 + 21 tests pass), as slice 4 did under D62, and ticket the seams with ticket 11 and the HITL (issue 21); (b) add a scripted-judge env and a launcher override now, so a real-CLI journey can drive P1–P4.
- Recommended: (a). Owner plan verbs belong to ticket 11, and (b) adds new test-only behavior to the product surface.
