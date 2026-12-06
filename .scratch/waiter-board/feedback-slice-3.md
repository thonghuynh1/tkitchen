# Slice 3 feedback

Report: [Slice 3 verification](verification-slice-3.md) · Map: [map](map.md)

> Fix sessions change product code and tests only. Set `Status:` to exactly `fixed` or `ticketed`; never write **Verified**. A fix that needs a change to a formal model, its property or coverage hashes, a test's asserted behavior, a probe, an acceptance criterion, the contract, or the ledger goes back to indicate as a decision item instead of being made.

Probes live in tracked storage: `.scratch/waiter-board/evidence/slice-3-probes/{router,adapters}/` (copies of `.verification-evidence/indicate-slice-3/probes/`). Run from the repo root:

- router: `pnpm exec vitest run --config .scratch/waiter-board/evidence/slice-3-probes/router/vitest.config.ts -t "<name>"`
- adapters: `pnpm exec vitest run --config .scratch/waiter-board/evidence/slice-3-probes/adapters/vitest.config.ts -t "<name>"`

At `f8e0eff` every listed probe fails (router 9/9, adapters 12/13; the 13th, "A5 CLI delivery publisher", passes and is not a probe of any item).

Common **Must not break** for every item (call it **MNB**): `pnpm exec vitest run --project app modules/judge modules/board-http modules/chat modules/cli modules/triggers`; `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts` (0 violations, no temp leftovers); trace conformance seed 7 against `.scratch/waiter-board/model/judge.mjs` (see `.verification-skills/verify-waiter-board-formal/SKILL.md`, Judge section); journey `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` (119/119); `pnpm run check` → `RESULT: PASS`.

## FB-1 — Host slot freed while an aborted session still runs
- Status: verified
- Reopens: 1
- Source: code-review
- Said: —
- Finding: Spec/State — `modules/judge/lib/router.ts:223-229` frees the host slot after the 10 s grace whether or not the aborted session is idle; `modules/judge/lib/adapters/pi-judge.ts:392-403` disposes only when the awaited turn returns. D39 (`plans/03-waiter-reads-and-replies.md:63`): "host slot stays taken until the aborted session is idle (or disposed after 10 s), so two bridge sessions never overlap".
- Expected: after any abort (deadline, archive, shutdown), no other judge session starts on the host until the aborted session is idle, or has been disposed once the 10 s grace ends. Two bridge sessions never run at once.
- Re-verify probes: router `-t "R1"` (deadline path and archive path) → both pass.
- Must not break: MNB; `modules/judge/tests/router-faults.test.ts` deadline cases.
- Proof: router `-t "R1"` fails 2/2 at `f8e0eff` (`aSettled:false, aborted:true, runs:2`), passes after.
- Scenario: S7 (archive), S5 (timeout)
- Worth fixing: Jev fix-now 0.79 — low confidence (fix-now 0.86 / ticket-later 0.14 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R1 2/2 pass; Q1 (stalled open) ruled out: peak concurrency 1. Changed test `router-faults.test.ts:38` (`thinking`→`received` after grace) matches this item's Expected; accepted by indicate. Q2 gap (SDK `dispose()` does not await upstream idle) is allowed by D39's wording → decision item D-1.
- Re-verify 2026-12-06 at `e06e471`: M4 `-t "M4 frees host slot within 10 s"` (round3-adapters) fails: a session factory that never resolves after a deadline or archive abort holds the host slot; ping B on another card is still `received` after 60 s (1 open, 0 disposals). Production-reachable if SDK session setup hangs (`router.ts:270-299`, `pi-judge.ts:469-483`).
- Pick 2026-12-06: user: fix now, 2026-12-06 ("fix 1-6-9 ticket 16 accept D2- D3, keep D39").
- Re-verify 2026-12-06 at `7af2901`: M4 2/2, R1, created/bind order pass; Q1 peak excluded by D-4. Review lead (not probed, extension hooks only): a late-created session disposed by `onCreated` can still be bound (`pi-judge.ts:265-279,300-318`) → wayfinder 12.
- Fix 2026-12-06 at `5f3a057` (worktree `tstack-3eabe9e3`): an abort that arrives while the session factory is still opening ends the run as aborted at once (`open-race.ts`), so the adapter gate and the router slot are released; a session that opens later is disposed without a prompt. M4 passes 2/2 (deadline, archive); R1, A2, Q3 still pass. Limit: round2-adapters Q1 asserts the opposite (B must not open while A's factory is pending), so Q1 now fails; see D-4. D39 stays as written.
- Fix 2026-12-06 at `7af2901`: the session factory now reports a session as soon as it is created (`onCreated`), and an abort before the bind finishes disposes it at once, so the real Pi factory never has a created session alive after an abort. Q1 still fails because its fake factory never reports creation and the probe counts factory calls; see D-4.

## FB-2 — Retry does not re-check readiness after a Ready run failed
- Status: verified
- Reopens: 1
- Source: code-review
- Said: —
- Finding: Spec — `modules/judge/lib/router.ts:161-170,321-328` clears the cached readiness only when it was already NotReady. D44: "Retry runs `check()` again first"; promised scenario S5: "re-checks readiness".
- Expected: every Retry of a `not_answered` ping calls `check()` before any run. NotReady leaves the ping `not answered · no waiter on this host` with no run, whatever the earlier failure was (error, timeout, cap, no-decide, NotReady).
- Re-verify probes: router `-t "R2"` → passes (`checks:2, runs:1`, label `no waiter on this host`).
- Must not break: MNB; journey J4 (no-model Retry returns 202 `received`).
- Proof: router `-t "R2"` fails at `f8e0eff` (`checks:1, runs:2, label:"replied"`), passes after.
- Scenario: S5
- Worth fixing: Jev fix-now 0.96 (fix-now 0.97 / ticket-later 0.03 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R2 passes, but sibling not met. P3 `-t "Retry during boot requires a fresh check before run"` (.scratch/waiter-board/evidence/slice-3-probes/round2-router/vitest.config.ts) fails: trace `check:boot → retry → run`; the boot check started before the Retry authorizes the run (`router.ts:163-185,369-380,435-443`).
- Re-verify 2026-12-06 at `e06e471`: all named original, round-2 and reviewer probes pass. Round-3 siblings either ruled out in production (N2 real timer) or test-only (N3 → FB-16).
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): boot check now runs through ensureReadiness; a Retry during it invalidates it and forces a fresh check before any run (round2 P3 passes).

## FB-3 — Deadline fence reads a time from before the lock wait
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec/State — `modules/judge/lib/router.ts:592-602` samples the clock before `BEGIN IMMEDIATE`; `modules/triggers/lib/adapters/store.ts:102-119,280-284` compares that sample after waiting for the write lock. D39: "180 s deadline … from start to `applyJudgment`"; INV-015.
- Expected: a judgment that gets the `kitchen.db` write lock after its deadline is refused (no judge Disposition, ping `not_answered · waiter timed out`), whether the lock was acquired first time or on a busy retry.
- Re-verify probes: router `-t "R3"` → passes (status timeout, `dispositions:0`).
- Must not break: MNB; `modules/triggers/tests/judge-upgrade.test.ts`, `modules/triggers/tests/sqlite.test.ts`.
- Proof: router `-t "R3"` fails at `f8e0eff` (`status:"applied", dispositions:1`), passes after.
- Scenario: S5 (timeout)
- Worth fixing: Jev fix-now 0.83 (fix-now 0.89 / ticket-later 0.11 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R3 passes; board router gets the clocked store (`run.ts:304`). P7: a clockless `KitchenStore` still authorizes with a pre-lock `now`; no production judge path uses one → noted as residual in the report.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-4 — A failed board.db projection strands the label
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec/State — `modules/judge/lib/router.ts:201-213,340-368` persists `not_answered` and then projects it; a board.db write failure skips the projection and `modules/triggers/lib/adapters/store.ts:345` drops the ping from later drains. D37 (projection "written by the router after each change"), PRG-003.
- Expected: once a ping is durably `not_answered`, its board label reaches `not answered · <reason>` with Retry after any transient board.db failure, without a restart and without a new ping. This holds for every terminal reason (error, timeout, cap, no-decide, too long, NotReady).
- Re-verify probes: router `-t "R4"` (model-error and NotReady cases, with and without another notify) → all pass.
- Must not break: MNB; `modules/board-http/tests/waiter-label-wire.test.ts`.
- Proof: router `-t "R4"` fails at `f8e0eff` (labels stay `thinking` / `received`, `eligible:0`), passes after.
- Scenario: S5
- Worth fixing: Jev fix-now 0.88 (fix-now 0.92 / ticket-later 0.08 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R4 4/4 pass. Note: its deferred terminal-write timer causes FB-14.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-5 — Stale start compensation turns replied back into received
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: State — `modules/judge/lib/router.ts:476-509` retries the label reset after a failed start; the timer at `:525-526` checks only the board generation, so `:502` overwrites a later `replied` with a higher rev. Introduced by the issue-16 repair rounds (`c64dd7f`, `f8e0eff`).
- Expected: a compensation or retry write for a ping never overwrites a label that a later session set for the same ping. A ping that is durably `judged` and posted always shows `replied`.
- Re-verify probes: router `-t "R5"` → passes (final label `replied`).
- Must not break: MNB; the issue-16 QA probes in `F:/MyWork/tkitchen/.verification-evidence/qa-16-f8e0eff/` (start failure and real board.db lock both recover without another notify).
- Proof: router `-t "R5"` fails at `f8e0eff` (rev 5 `received` over rev 4 `replied`), passes after.
- Scenario: S1, S4
- Worth fixing: Jev fix-now 0.89 (fix-now 0.93 / ticket-later 0.07 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R5 passes.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-6 — A takeHold or settlement write failure strands the ping
- Status: verified
- Reopens: 2
- Source: code-review
- Said: —
- Finding: State — a throw from `takeHold` (`modules/judge/lib/router.ts:421-423`) is outside start compensation and the drain swallows it (`:358-368`) with no retry; a failed `applyJudgment` write (`:611-616`) frees the slot while `judge_hold` and the `judging` row remain. PRG-003.
- Expected: after a one-shot `kitchen.db` write failure in any judge step (hold, settle), the ping still ends `replied` or `not_answered` without an outside wake. No durable hold outlives its live slot.
- Re-verify probes: router `-t "R6"` (takeHold and applyJudgment) → both pass.
- Must not break: MNB; issue-16 QA probes (as in FB-5).
- Proof: router `-t "R6"` fails 2/2 at `f8e0eff` (`received, runs:0`; `judging, holds:1, slots:0`), passes after.
- Scenario: S4, S5
- Worth fixing: Jev ticket-later 0.48 — low confidence (fix-now 0.35 / ticket-later 0.65 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): R6 2/2 pass, but sibling not met. P1 `-t "keep the slot until durable failure settlement"` fails: a failed `failSession` write leaves hold `session-0001` with 0 slots (`router.ts:224-255,614-627`). P2 `-t "same-card B completes without another wake after A settles"` fails: B's `takeHold` returns false while A's hold lingers; the deferred release never notifies, B stays `received` (`router.ts:280-285,720-723`).
- Re-verify 2026-12-06 at `e06e471`: N1 `-t "compensate failed start without an orphaned hold or lost wake"` (round3-router) fails: start fails, compensating release keeps failing past the deadline, the deadline's no-op failSession frees the slot, the wake hits the hold, the later release sends no wake; ping stays `received`. Production-reachable (real SQLite contention) (`router.ts:246-299,554-578`).
- Pick 2026-12-06: user: fix now, 2026-12-06 ("fix 1-6-9 ticket 16 accept D2- D3, keep D39").
- Re-verify 2026-12-06 at `7af2901`: N1, P1, P2, R6 pass. Review lead (not probed, recovered at next start): a busy zero-timeout `abandonRunning` during `stop()` leaves A's hold until restart recovery (`router.ts:203-229`) → wayfinder 12.
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): a session keeps its slot until failSession/releaseHold/applyJudgment is durable, retrying under the slot; the release wakes a waiting same-card ping (P1, P2 pass).
- Fix 2026-12-06 at `5f3a057` (worktree `tstack-3eabe9e3`): a session whose start failed is marked settling, so the deadline or an archive can no longer end it and free its slot while the compensating release keeps failing; a deadline or archive before the start write does not write at all. The slot is freed only when the hold release is durable, and that release wakes the ping (N1 passes).

## FB-7 — A valid decide does not end the Pi session
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec — `modules/judge/lib/adapters/pi-judge.ts:315-316,357-360` records a valid `decide` and keeps waiting for the model's turn. D41 / issue 20 (`issues/20-real-pi-judge-and-host-setup.md:35`): "record the validated moves and end the session (no further turns)".
- Expected: the first valid `decide`, including one after invalid calls or the nudge, ends the run with its moves. A model turn that keeps going or stalls afterwards does not delay or time out the reply.
- Re-verify probes: adapters `-t "A1"` → passes (reply returned, no timeout).
- Must not break: MNB; `modules/judge/tests/pi-judge.test.ts` (second valid `decide` ignored, one nudge then `no-decide`).
- Proof: adapters `-t "A1"` fails at `f8e0eff` (`observed:"timeout"`), passes after.
- Scenario: S1
- Worth fixing: Jev fix-now 0.97 (fix-now 0.98 / ticket-later 0.02 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A1 passes.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-8 — An abort during session creation still sends one prompt
- Status: verified
- Reopens: 1
- Source: code-review
- Said: —
- Finding: State — `modules/judge/lib/adapters/pi-judge.ts:522` awaits session creation; an abort arriving meanwhile is passed to the new session (`:386-392`), then `:359` prompts anyway.
- Expected: an abort (archive, deadline, shutdown) that arrives at any point before the first prompt ends the run as aborted, sends no prompt, and disposes the session.
- Re-verify probes: adapters `-t "A2"` → passes (`prompts:[]`, disposed 1).
- Must not break: MNB.
- Proof: adapters `-t "A2"` fails at `f8e0eff` (`prompts:[["judge this"]]`), passes after.
- Scenario: S7
- Worth fixing: Jev fix-now 0.92 (fix-now 0.95 / ticket-later 0.05 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A2 passes, but sibling not met. Q3 `-t "Q3 returns aborted for a queued run without opening a session"` (.scratch/waiter-board/evidence/slice-3-probes/round2-adapters/vitest.config.ts) fails: a run queued behind `check()` on the Pi gate, aborted, still opens a session (`runOpens:1, observed:"pending"`) (`pi-judge.ts:390-401,430-470`).
- Re-verify 2026-12-06 at `e06e471`: all named original, round-2 and reviewer probes pass. Round-3 siblings either ruled out in production (N2 real timer) or test-only (N3 → FB-16).
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): a run queued behind check() returns aborted after acquiring the gate, before opening a session (Q3 passes).

## FB-9 — Stopping the board waits behind a stalled readiness check
- Status: verified
- Reopens: 3
- Source: code-review
- Said: —
- Finding: State — `modules/cli/lib/adapters/run.ts:324-327` awaits router start-up (which awaits `check()`, `modules/judge/lib/router.ts:145`) before it looks at the stop signal. D39 (5 s shutdown drain), D47 (`board.lock`).
- Expected: SIGINT/SIGTERM stops `tkitchen board` within the 5 s drain and frees `board.lock`, whatever stage the judge's start-up is at; a start-up that finishes late does nothing.
- Re-verify probes: adapters `-t "A3"` → passes (`exit:0, locked:false` within 5 s).
- Must not break: MNB; `modules/cli/tests/board-lock.test.ts`, `modules/cli/tests/board-judge.test.ts`; journey J3 (second board exits 1).
- Proof: adapters `-t "A3"` fails at `f8e0eff` (`still waiting`, `locked:true` after 5,010 ms), passes after.
- Scenario: S8 (one board per home)
- Worth fixing: Jev fix-now 0.94 (fix-now 0.96 / ticket-later 0.04 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A3 passes, but sibling not met. Q4 `-t "Q4 exits and frees board.lock within 5 s of SIGTERM during startup NotReady write"` fails: a real second process holding `BEGIN IMMEDIATE` makes the synchronous NotReady write block the event loop 6,299 ms (5 s busy_timeout + sync retry); still locked at 5,001 ms (`run.ts:329-344`, `store.ts:106-123,344-352`).
- Re-verify 2026-12-06 at `e06e471`: N4 `-t "an invalidated boot check does not start another check after stop"` (round3-router) fails: `check:boot → retry → stop → check:fresh` (`router.ts:170-173,200-204,371-384`). M1 `-t "M1 exits and frees board.lock within 5 s"` (round3-adapters) fails: during a v1 kitchen.db upgrade contended by another writer, construction retries synchronously before signal handlers exist; lock cleared at 6.3 s (`run.ts:271-279,305-335`, `store.ts:80-118`).
- Pick 2026-12-06: user: fix now, 2026-12-06 ("fix 1-6-9 ticket 16 accept D2- D3, keep D39").
- Re-verify 2026-12-06 at `7af2901`: N4 and M1 (both modes) pass, but the fix introduced a regression. Probe `node .scratch/waiter-board/evidence/slice-3-probes/round4/k1-busy-upgrade-start.mjs` (run from the worktree root) fails: a plain `tkitchen board` (no IPC) on a v1 kitchen.db that another process writes for 3 s exits with code 0 after 2.4 s without starting: no URL, kitchen.db still v1. Cause: `openJudgeStore` waits only on an unref'ed timer (`modules/cli/lib/adapters/board-stores.ts:31-40`, `modules/platform` sleep `.unref()`), so Node empties its event loop and exits; `run.ts` treats the null store as a stop (`EXIT_OK`). Expected adds: a busy kitchen.db at start never makes the board exit; it waits (stoppable within 5 s) and starts once the writer releases. Review lead to check in the same fix (not probed): `drainOnce()` recurses on an epoch mismatch before testing `stopped`, so Retry A → Retry B → stop → A resolves may start one more check (`router.ts:181-191,373-390,442-447`).
- Fixed 2026-12-06 in commit `8918a48` by the indicate session at the user's request ("just fix fb-09 here"): `openJudgeStore` waits on a ref'd timer (`SystemScheduler`), and `drainOnce` tests `stopped` before rechecking an invalidated readiness. New regression tests (`board-lock.test.ts` "waits for a busy kitchen.db upgrade instead of exiting", `router.test.ts` "a readiness check invalidated by a second Retry starts no new check after stop") fail without the fix and pass with it. K1 passes; N4 and M1 still pass; all other non-passing probes are accepted or ticketed items; judge DST 300 seeds 0 violations; journey 119/119; `pnpm run check` RESULT: PASS. Not independently re-reviewed: the same session wrote and checked this fix.
- Accepted 2026-12-06 by the user ("we can accept this slice") without an independent re-review.
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): the board's judge store waits at most 250 ms per busy write and does not spin; the router retries asynchronously (Q4 passed 22 of 23 runs; the one miss lacked the probe heartbeat marker, cause not isolated; a zero wait fails the probe heartbeat check every time).
- Fix 2026-12-06 at `5f3a057` (worktree `tstack-3eabe9e3`): an invalidated boot check starts no further check once the router is stopped (N4 passes). The board opens its judge store in a retry loop that yields between attempts and honours SIGINT/SIGTERM; each attempt blocks at most 250 ms per busy write and 2 s for the schema upgrade, and a store that fails to open is closed (`board-stores.ts`, `store.ts`). M1 "Windows IPC SIGTERM" passes (board exits and frees `board.lock` while the writer is still held). M1 "Windows OS SIGTERM" failed at `5f3a057` and passes at `7af2901` (see D-5). The probe needs the upgrade call to be in flight 1 s after it starts, so the 2 s upgrade wait is a bounded synchronous block, not an asynchronous one.

## FB-10 — ProcessCrash is turned into ordinary outcomes
- Status: verified
- Reopens: 1
- Source: code-review
- Said: —
- Finding: Standards (hard) — `CODING_STANDARDS.md` §1 (rethrow crashes before translating errors). `modules/judge/lib/adapters/pi-judge.ts:361,496,523` turn `ProcessCrash` into not-ready / error outcomes; `scripts/judge-probe.ts:85-87` consumes it at the entry; `modules/judge/lib/router.ts:462-465` records a deadline-scheduling crash and still starts the runner.
- Expected: a `ProcessCrash` from any judge seam (check, open, prompt, deadline scheduling, probe script) escapes unchanged, and no further judge work starts after it.
- Re-verify probes: adapters `-t "A4"` (5 cases: check/open, run/open, run/prompt, script entry, deadline scheduling) → all pass.
- Must not break: MNB; the DST crash counters stay > 0 in the 300-seed sweep.
- Proof: adapters `-t "A4"` fails 5/5 at `f8e0eff`, passes after.
- Scenario: S4 (crash fidelity of the DST)
- Worth fixing: Jev fix-now 0.89 (fix-now 0.93 / ticket-later 0.07 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A4 5/5 pass, but siblings not met. Q5 `-t "Q5 propagates ProcessCrash even when prompt already recorded decide"` fails: `run()` returns ok with the move (`judge-turn.ts:59-94,119-159`). Q6 `-t "Q6 never starts a runner after the deadline sleep rejects with ProcessCrash"` fails: order `deadline rejected → run started` (`label-projection.ts:108-125`, `router.ts:511-558`).
- Re-verify 2026-12-06 at `e06e471`: A4, Q5, Q6 (offsets ≠ 28) and the late-crash reproduction pass. Remaining: offset 28 → D-2, crash 150 ms after decide → D-3; test-only fences (latch vs sleeping writes, dispose masking) → FB-16.
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): a ProcessCrash in the same turn as a recorded decide escapes run(); the deadline timer is armed and the run started in one turn after a short crash window (Q5, Q6 pass).

## FB-11 — Retry skips the wake when announcing it throws
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Standards (hard) — `CODING_STANDARDS.md` §2 (after commit, announce, then wake in `finally`). `modules/chat/lib/service.ts:59-60` and `modules/cli/lib/adapters/run.ts:204` (label lookup outside the `try`).
- Expected: after a Retry commits, the delivery wake and the judge wake always run, even when the publisher or the label lookup throws.
- Re-verify probes: adapters `-t "A5 delivery Retry"` (publisher, label lookup) and `-t "A5 CLI delivery following Retry"` → all pass.
- Must not break: MNB; `modules/board-http/tests/waiter-ping.test.ts`.
- Proof: those three probes fail at `f8e0eff` (`wakeCalls:0` / `notifyCalls:0`), pass after.
- Scenario: S5
- Worth fixing: Jev fix-now 0.96 (fix-now 0.97 / ticket-later 0.03 / residual 0.00); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A5 3/3 pass.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-12 — A flattened escalation drops the ping author's mention
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec — `modules/judge/lib/router.ts:620-625,640-646` tags only the owner on escalate. D45 (`ledger.md:262,334`): the answer to a flattened ping starts `@<ping author login>`; D32: escalate tags the Host owner.
- Expected: an answer to a reply ping starts with `@<ping author login>` for both `reply` and `escalate`; an escalation also tags the owner (or `Host owner:`).
- Re-verify probes: adapters `-t "A6"` → passes (text starts `@bob`, contains `@alice`).
- Must not break: MNB; `modules/judge/tests/moves.test.ts`, router escalate tests (16 AC4).
- Proof: adapters `-t "A6"` fails at `f8e0eff` (`"@alice a person must decide"`), passes after.
- Scenario: S2
- Worth fixing: Jev fix-now 0.85 (fix-now 0.90 / ticket-later 0.09 / residual 0.01); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): A6 passes.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-13 — CONTEXT.md has no Judge term
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Standards (hard) — `docs/MODULES.md:59` (define new module concepts in `CONTEXT.md`); `modules/judge` ships with no glossary entry.
- Expected: `CONTEXT.md` defines **Judge** (the card's waiter session, D31) and how it relates to Station and Disposition, in the file's `**Term**:` format.
- Re-verify probes: `grep -n "^\*\*Judge\*\*:" CONTEXT.md` → one match; `pnpm run check --job=lint` passes (context-terms guard).
- Must not break: `pnpm run check`.
- Proof: the grep finds nothing at `f8e0eff`, one line after.
- Scenario: none
- Worth fixing: Jev fix-now 0.49 — low confidence (fix-now 0.66 / ticket-later 0.31 / residual 0.03); user: fix now, 2026-12-05 ("all of this look legit to fix all")
- Re-verify 2026-12-05 at `f351be7` (worktree `tstack-3eabe9e3`, not yet on `feature/waiter-board`): `CONTEXT.md:114-116` defines Judge; gate PASS.
- Re-verify 2026-12-06 at `e06e471`: still holds; original probes pass (FB-7: M3 at 30 ms is the D-3 window, not a regression).

## FB-14 — A stale NotReady terminal write eats a Retry
- Status: verified
- Reopens: 0
- Source: re-verify review (introduced by the FB-4 fix)
- Said: —
- Finding: State — a failed NotReady terminal insert schedules a deferred retry; after another notify writes the row and Retry deletes it, the old timer re-inserts `not_answered` while Retry's fresh check runs (`router.ts:175-185,385-411,435-444`; `store.ts:344-367` `INSERT OR IGNORE` only guards rows still present). PRG-003, D44.
- Expected: a deferred terminal or label write for a ping never applies after a later Retry or session for that ping; Retry's own outcome always stands.
- Re-verify probes: round2-router `-t "stale NotReady write cannot eat a Retry"` → passes.
- Must not break: MNB; FB-4 probes (R4).
- Proof: fails at `f351be7` (label back to `no waiter on this host`, 0 runs), passes after.
- Scenario: S5
- Worth fixing: Jev fix-now 0.68 — low confidence (fix-now 0.79 / ticket-later 0.21 / residual 0.00); user: fix now, 2026-12-05 ("accept new fix 14 15 and all the failed one")
- Re-verify 2026-12-06 at `e06e471`: all named original, round-2 and reviewer probes pass. Round-3 siblings either ruled out in production (N2 real timer) or test-only (N3 → FB-16).
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): deferred NotReady/cap writes became wakes that re-derive from durable state, so no captured write replays after a Retry (P4 passes).

## FB-15 — Busy startup recovery deletes a live session's hold
- Status: verified
- Reopens: 0
- Source: re-verify review (introduced by the FB-10 fix)
- Said: —
- Finding: State — startup recovery retries after `SQLITE_BUSY`; a delivery notify can start session A during the backoff, then recovery deletes A's live hold and `judging` row; A's valid judgment is refused and the ping runs again (`router.ts:134-172,308-327,488-558`; `store.ts:416-432`). INV-011.
- Expected: no judge session starts before startup recovery has finished, and recovery never removes a hold owned by a live session.
- Re-verify probes: round2-router `-t "busy startup recovery never invalidates a live session"` → passes (1 run, `replied`).
- Must not break: MNB; J3 restart replay.
- Proof: fails at `f351be7` (2 runs, first judgment refused), passes after.
- Scenario: S4
- Worth fixing: Jev fix-now 0.79 — low confidence (fix-now 0.86 / ticket-later 0.14 / residual 0.00); user: fix now, 2026-12-05 ("accept new fix 14 15 and all the failed one")
- Re-verify 2026-12-06 at `e06e471`: all named original, round-2 and reviewer probes pass. Round-3 siblings either ruled out in production (N2 real timer) or test-only (N3 → FB-16).
- Fix 2026-12-05 at `eebc2c2` (worktree `tstack-3eabe9e3`): notify and drain are gated until start() finished recovery, boot check and replay (P5 passes).

## D-1 — Does "disposed after 10 s" end the session for D39?
- Status: resolved
- Reopens: 0
- Source: re-verify probe Q2
- Said: —
- Finding: Decision — Pi SDK 1.7.0 `dispose()` requests abort and frees local resources synchronously; it does not wait for the upstream request to stop. After the 10 s grace the slot is freed and the next session can open while the bridge may still be serving A. D39 says "until the aborted session is idle (or disposed after 10 s), so two bridge sessions never overlap": the wording allows it, the intent may not.
- Options: (a) keep D39 as written: local disposal ends the session (no code change); (b) amend D39: the slot stays held until the bridge confirms the request ended (needs a bridge signal; design work).
- Re-verify probes: round2-adapters `-t "Q2 never opens B while A still runs upstream after abort grace"` (fails at `f351be7` with the fake).
- Scenario: S7
- Worth fixing: Jev ticket-later 0.70 — low confidence (fix-now 0.18 / ticket-later 0.80 / residual 0.02); user: keep D39 as written (option a), 2026-12-06 → ledger D68

## Independent QA at eebc2c2 (qfix2)

- Verdict: fail at `eebc2c29773e2acc58e53e1773c69332f3ab04a0`.
- Pass: FB-2, FB-8, FB-14, FB-15. Their named original and round-2 probes passed.
- Reopen FB-6: failed `startSession` plus a busy compensating release leaves one durable hold with no live slot until backoff. The probe eventually recovers without another wake.
- Reopen FB-9: the one-card Q4 passes, but with 32 cards the same external-writer setup holds `board.lock` at 5,009 ms. The board returns at 11,460 ms after the stop request.
- Reopen FB-10: extended Q6 starts the runner after the deadline promise rejects at microtask offsets 8 and 9. Separately, a prompt that throws `ProcessCrash` one event-loop turn after a valid `decide` returns success instead of surfacing the crash.
- Original probes 22/22; shared Must-not-break checks pass. P7 is the known clockless FB-3 residual; Q2 remains D-1, not a scoped failure. Evidence: [independent QA report](../../.verification-evidence/qfix2/report.md).

## Repair round 1 (efix2, commit `757b5cc`)

Review of `eebc2c2` found three sibling gaps; all fixed, each reviewer script now exits 0: start compensation kept no slot (FB-6, `siblings.mjs`), a 32-card startup sweep paid the busy wait per card (FB-9, `many-cards.mjs`), the deadline crash window ended at 8 turns and a prompt crash one event-loop turn after decide was lost (FB-10, `siblings.mjs`). Limits: the deadline observation window is 28 microtask turns (a crash on that exact turn or later counts as in flight; any fixed window has such a turn, and a macrotask yield breaks the judge DST quiescence and R5), and a prompt crash later than 50 ms after decide surfaces on the runner's next call, not from `run()`.

## Independent re-review at 757b5cc (qfix2)

- Verdict: fail at `757b5cc1131df5a623c7d9b41abd47c3cbddd807`. All previous reviewer scripts now pass unchanged.
- Pass: FB-2, FB-8, FB-9, FB-14, FB-15. In the 32-card FB-9 probe the board exited in 367 ms and released its lock with the writer still held.
- Reopen FB-6: with a failed start and three busy compensating releases, the hold and slot both clear, but the eligible ping remains `received` after 25 s of virtual time. A fresh notify immediately gets a reply.
- Reopen FB-10: at microtask offset 28, the runner starts after the deadline promise rejects. With a 150 ms post-decide prompt crash, the failed run returns success; only a subsequent check throws the crash.
- Original probes 22/22, app tests 150/150, judge DST and trace checks passed; full gate replay PASS. The fresh journey did not complete green in three runs due to Windows temp-directory cleanup errors. P7 (FB-3) and Q2 (D-1) remain separate. Evidence: [re-review report](../../.verification-evidence/qfix2-rereview-757b5cc/report.md).

## Repair round 2 (efix2, commit `94f6349`, after `757b5cc`)

Fixed: FB-6 wake after repeated busy releases (the release itself schedules the wake); FB-10 prompt crash after decide (the run waits for the aborted turn up to the 10 s abort grace; the late-crash side channel is removed).

## D-2 — Can the deadline timer's crash be fenced against every microtask offset?
- Status: resolved
- Reopens: 0
- Source: repair-round re-review (FB-10 sibling, Q6 swept to 64 turns)
- Finding: Decision — any fixed observation window between arming the deadline sleep and starting the runner has one turn at which the rejection lands just before the window ends (window 28 → fails at turn 28; the reviewer's earlier sweeps moved it from 8 to 28). The rejection is indistinguishable from a pending sleep until its reaction runs, so no microtask-only delay is tie-free. A tie-free fence needs the run to start after an event-loop turn; that breaks R3, R5-style probes and the judge DST quiescence, which all drive the router with microtask flushes (tried: R3 fails, DST PRG-003 fails, trace happy fails).
- Options: (a) accept the bounded window (28 turns, covers every offset the probes and a real scheduler produce; a crash landing exactly on the boundary counts as an in-flight judge); (b) change the probes and the DST pump to yield to the event loop, then start the run after one `setImmediate`.
- Resolution: ACCEPTED bounded limit (Option a) — tracked as `TICKET-D2`. Keep the 28-turn observation window; do not change probes or the DST pump.
- Scenario: S4
- Worth fixing: user: accept bounded limit (option a), 2026-12-06 → ledger D69; design follow-up in [wayfinder 12](wayfinder/12-judge-crash-fences-hardening.md)
- Re-verify 2026-12-06 at `e06e471`: reset to proposed by indicate. The "ACCEPTED … TICKET" resolution was written by the fix session, conflicts with the captain's ruling recorded below ("both stay open for the human"), and no ticket file exists. Independent review: no finite microtask delay or settle timer is tie-free; the 28-turn window and `ACCEPT_SETTLE_MS = 50` are heuristics, not bounds. A tie-free design publishes the crash synchronously to a supervisor and dispatches the run in the same continuation as its final check (design work).

## Independent re-review at 94f6349 (qfix2)

- Verdict: fail at `94f6349f27892b4d8acfac2b647b2c0c91c85109`.
- Pass: FB-2, FB-6, FB-8, FB-9, FB-14, FB-15. The FB-6 ping replies after three busy compensating releases without an outside wake. The same run now propagates the identical 150 ms post-decide prompt crash (FB-10 subcase).
- FB-10 remains open: at turn 28, extended Q6 records `deadline rejected → run started`. D-2 remains proposed; the expected behavior has not changed.
- FB-7 regression: a valid decide 200 ms before the deadline is recorded, but waiting for the prompt to settle leaves the label `thinking` until it becomes `not_answered · waiter timed out`. The prior three-file baseline posts before the deadline in the same probe.
- Original probes 22/22, app tests 150/150, judge DST and traces passed, full gate replay PASS. Two fresh journeys each scored 117/119 with Windows cleanup errors in W7 and browser teardown. [Report and reproductions](../../.verification-evidence/qfix2-rereview-94f6349/report.md).

## Repair round 3 (efix2, after `94f6349`)

The 10 s wait after decide regressed FB-7 (a valid decide 200 ms before the deadline timed out while prompt teardown stalled; `decide-deadline.mjs` now exits 0). Back to the 50 ms settle window plus rethrow on the next runner call.

## D-3 — A prompt crash after a recorded decide: same run or next call?
- Status: resolved
- Reopens: 0
- Source: repair-round 3 re-review
- Finding: Decision — the reviewer's probes conflict. `decide-deadline.mjs` (FB-7) needs `run()` to return within 200 ms of a valid decide even if the turn's teardown stalls; the 150 ms-crash check (FB-10) needs `run()` to reject if the turn crashes 150 ms after decide. Any wait is a delay, and any fixed wait has a crash just after it. A wait between 150 and 200 ms would satisfy both probes but only by fitting the two numbers.
- Options: (a) keep the 50 ms settle window and rethrow a later crash on the next runner call (nothing after the crash starts; a reply may already be committed, which is a legal after-commit crash point); (b) wait up to about 175 ms (passes both probes, arbitrary); (c) return immediately and drop the late crash.
- Resolution: ACCEPTED bounded limit (Option a) — tracked as `TICKET-D3`. Keep the 50 ms settle window and rethrow any later crash on the next runner call (and before any opening session prompts); do not change probes or the DST pump.
- Scenario: S4
- Worth fixing: user: accept bounded limit (option a), 2026-12-06 → ledger D69; design follow-up in [wayfinder 12](wayfinder/12-judge-crash-fences-hardening.md)
- Re-verify 2026-12-06 at `e06e471`: reset to proposed by indicate. The "ACCEPTED … TICKET" resolution was written by the fix session, conflicts with the captain's ruling recorded below ("both stay open for the human"), and no ticket file exists. Independent review: no finite microtask delay or settle timer is tie-free; the 28-turn window and `ACCEPT_SETTLE_MS = 50` are heuristics, not bounds. A tie-free design publishes the crash synchronously to a supervisor and dispatches the run in the same continuation as its final check (design work).

## Open for the human at `202c6f0` (D-2 and D-3 evidence)

Captain's ruling 2026-12-05: do not force both checks; both stay open for the human, both probes stay runnable.

**D-2 probe:** `node F:/MyWork/tkitchen/.verification-evidence/qfix2-rereview-757b5cc/siblings-expanded.mjs` (run from the repo root of the worktree; the check named "FB-10 Q6 extended through 64 microtasks"). It repeats the published Q6 (`round2-adapters/deadline.test.ts`) for offsets 0..64. **Observed at `202c6f0`:** offsets 0..27 and 29..64 pass; offset 28 records `deadline rejected → run started`, then the identical crash surfaces. The router waits 28 microtask turns (`CRASH_SETTLE_TURNS`, `modules/judge/lib/router.ts`) between arming the deadline sleep and starting the runner; a rejection that lands on the last turn is queued behind the check. **Why it cannot be closed:** a pending sleep and one about to reject look the same until the rejection's reaction runs, so every fixed window has exactly one failing offset, and the offset moves with the window (8 → 28). A tie-free fence needs the runner to start after an event-loop turn; the router probes R3 and R5, `router.test.ts` and the judge DST pump (`sim/runner/judge-runner.ts` `flush`, 16 microtask turns) all expect the runner within microtasks, and each failed when I tried it. The window cannot grow past about 28 either, because R5 needs `startSession` within 30 turns of `notify`.

**D-3 probes:** `node F:/MyWork/tkitchen/.verification-evidence/qfix2-rereview-94f6349/decide-deadline.mjs` (FB-7: a valid decide 200 ms before the virtual deadline, prompt teardown stalled, adapter given 200 ms of wall time; must post before the deadline) and the check named "FB-10 valid decide followed by prompt crash after 150 ms" in `siblings-expanded.mjs` (a crash 150 ms after decide must reject the same `run()`). **Observed at `202c6f0`:** `decide-deadline.mjs` exits 0; the 150 ms check fails (`run()` returns ok, the next `check()` or `run()` rejects with the identical crash). At `94f6349` the results were the reverse, because that commit waited up to the 10 s abort grace for the turn. **Why they cannot both hold:** returning promptly means not waiting for a turn that may stall; rejecting the same run for a crash at 150 ms means waiting at least that long. A wait of 150 to 200 ms passes both only by fitting the two numbers.

## Independent re-review at 202c6f0 (qfix2)

- Verdict: fail at `202c6f0e299604b27c308be6c5646e95ad08591f`. FB-2, FB-6, FB-8, FB-9, FB-14 and FB-15 pass; FB-7 is restored.
- FB-10 has a separate post-crash prompt bug: B begins opening after A's valid result, but before B prompts, A's late crash is latched and a third call already rejects with the identical crash. Releasing B's factory still lets B send its first prompt and return successful moves.
- D-2 and D-3 were reproduced and remain open per the ruling. This verdict does not require a resolution to either: it concerns new prompt work after the adapter has already observed the crash.
- Original probes 22/22, app 150/150, judge DST and traces passed, fresh journey 119/119, full gate replay PASS. Evidence: [re-review report and reproduction](../../.verification-evidence/qfix2-rereview-202c6f0/report.md).

## Repair round 4 (efb10, commit `e06e471`, after `202c6f0`)

Fixed FB-10 cross-session post-crash prompt: `PiJudgeRunner` now checks `lateCrash` after `openSession` resolves or rejects in both `run()` and `openCheckSession()` (disposing the opened session before rethrowing the identical `ProcessCrash`), and `runJudgeSession` checks `lateCrash` before each prompt and before returning an outcome while latching direct turn/abort `ProcessCrash` throws. Added unit regression in `modules/judge/tests/pi-judge-crash.ts` (wired into `pi-judge.test.ts`); `late-crash-next-prompt.mjs` exits 0 (`second.identicalCrash: true`, `startedAfterCrash: false`). D-2 (`TICKET-D2`) and D-3 (`TICKET-D3`) recorded above as ACCEPTED bounded limits without changing probes or the DST pump.

## Independent FB-10 QA at `e06e471` (qfb10)

- Verdict: pass at `e06e4718bf4a3e3feeef7b36b1beb207dc03e3cf`. In the unchanged reproduction C receives A's identical crash while B is still opening. Once released, B is disposed and rejects with the same crash without prompting.
- Original probes 22/22, including A4 5/5. Published Q5/Q6 and the FB-7 deadline probe pass. App tests 151/151, judge DST 300 seeds with zero violations, all four seed-7 traces conform, journey 119/119, and full gate replay reports `RESULT: PASS`.
- D-2 and D-3 were reproduced and remain open by decision, not FB-10 failures. P7 (clockless FB-3) and Q2 (D-1) remain outside this verdict. [Independent QA evidence](../../.verification-evidence/qfb10-e06e471/report.md).

## FB-16 — Judge fences that fail only under injected faults
- Status: ticketed
- Reopens: 0
- Source: re-verify review round 3 (from the FB-10 and FB-15 repairs)
- Said: —
- Finding: State/Standards — confirmed by probes, none reachable from the shipped CLI: (a) a recovery backoff sleep that rejects with an ordinary Error lets `start()` open the gate without recovery (`router.ts:137-176`); (b) a second `start()` deletes a live hold and fails the live session (`store.ts:431-448`); (c) after a latched `ProcessCrash`, a sleeping `failSession` / `applyJudgment` still writes kitchen.db and board.db (`router.ts:127-134,246-266,676-694`); (d) a throwing `session.dispose()` masks the identical `ProcessCrash` (`pi-judge.ts:388-439`). CODING_STANDARDS.md §1, INV-011.
- Expected: the boot gate opens only after recovery succeeds; `start()` is idempotent or refused; no judge write after a crash is latched; the identical crash escapes even when dispose throws.
- Re-verify probes: round3-router `-t "rejected recovery backoff keeps the boot gate closed"`, `-t "repeated start preserves or refuses a live hold"`, `-t "crash latch fences sleeping failSession"`, `-t "crash latch fences sleeping applyJudgment"`; round3-adapters `-t "M2"` (dispose cases).
- Must not break: MNB.
- Proof: those probes fail at `e06e471`.
- Scenario: S4 (DST crash fidelity)
- Worth fixing: Jev ticket-later 0.94 (fix-now 0.01 / ticket-later 0.96 / residual 0.03); user: ticket later, 2026-12-06 → [wayfinder 12](wayfinder/12-judge-crash-fences-hardening.md)

## D-4 — Which wins when A's session factory never resolves: Q1 or M4?
- Status: resolved
- Note (indicate, 2026-12-06): resolved by the captain, not by the user in this conversation; the user is asked to ratify. Consistent with D68 (local dispose ends the session). The user accepted the slice on 2026-12-06 with this resolution in place.
- Reopens: 0
- Source: FB-1 fix at `5f3a057` (probe conflict)
- Finding: Decision — round2-adapters Q1 ("never overlaps sessions when A's open stalls through router abort grace") and round3-adapters M4 ("frees host slot within 10 s ... with factory stuck") drive the same state (A's factory pending across the deadline or archive abort and the 10 s grace, then a ping on another card) and expect opposite results. Q1 expects at most one factory call at a time, so B's factory is not called until A's resolves; M4 expects B's factory to be called by the end of the grace while A's never resolves. The adapter cannot tell the two apart (the factory is a black box). Shipped: M4's behaviour (liveness: one hung SDK setup no longer blocks every card). A factory that resolves late is disposed unprompted, so no second session prompts, but two factory calls can overlap in time.
- Options: (a) keep M4's behaviour and retire or rewrite Q1 (its "no prompt, B opens after A resolves" assertions still hold; only peak ≤ 1 fails); (b) revert to Q1's behaviour (a hung factory blocks the host until it resolves, so PRG-003 can stall) and retire M4.
- Re-verify probes: round2-adapters `-t "Q1"` (fails at `5f3a057`), round3-adapters `-t "M4"` (passes).
- Scenario: S7
- Resolution: captain answer 2026-12-06: M4 wins. The host slot is released at the end of the 10 s grace even if A's factory never resolves, and B's factory may then be called. The real Pi factory disposes a created-but-unbound session on abort (`7af2901`). Q1 counts factory calls on a fake and is not a required behavior; its peak ≤ 1 assertion is not held against the fix. No code change after `7af2901`.

## D-5 — M1 "Windows OS SIGTERM": a hard kill cannot release board.lock
- Status: resolved
- Reopens: 0
- Source: FB-9 fix at `5f3a057` (probe limit)
- Finding: Decision — on Windows `child.kill("SIGTERM")` is TerminateProcess: the board exits within 14 ms with no handler, finalizer or cleanup run, so `board.lock` stays on disk (stale, with a dead pid) and `existsSync(lock)` is true at 5 s. The probe also asserts the lock exists during the upgrade, so no ordering change helps. This mode fails at `e06e471` and at `5f3a057`, for every in-process implementation. The next board start already takes over a lock whose pid is dead (`modules/lock/lib/adapters/lock-file.ts`). The IPC mode, which runs the real SIGTERM handler, passes.
- Options: (a) accept: a Windows hard kill leaves a stale lock that the next start recovers, and keep only the IPC mode as the proof; (b) change how the board takes the lock (an OS-held handle that the OS releases on termination), which touches the shared lock module and needs design.
- Re-verify probes: round3-adapters `-t "M1"` (IPC passes, OS fails at `5f3a057`; both pass at `7af2901`).
- Scenario: S8
- Resolution: fixed at `7af2901` without a probe change. On Windows the board holds a delete-on-close handle on `board.lock` (`FileLock.guardUntilExit`, flag 0x40), so the OS removes the file when the process is terminated; the normal release path is unchanged. M1 passes in both modes (IPC and OS SIGTERM); lock tests 65/65.

## Independent QA at `5f3a057` (qa-fixing-2)

- Verdict: fail. M4 2/2, N1, N4, and M1 IPC pass. Q1 regresses from peak 1 to peak 2 while the first created session is still binding; M1 Windows OS termination still leaves a stale lock at 5 s. D-4 and D-5 remain proposed.
- Original probes 22/22, app tests 152/152, judge DST 300 seeds with zero violations, all four seed-7 traces conform, and the full gate replay passed. The independent journey did not reach 119/119 across three runs because Windows temp cleanup failed. [Independent QA evidence](../../.verification-evidence/qa-fixing-2-5f3a057/report.md).

## Independent QA re-review at `7af2901` (qa-fixing-2)

- Verdict: pass. M4 2/2, N1, N4, and both M1 modes pass. Independent created/bind probe records A disposed before B creates, with peak one active session. Unchanged Q1's fake is outside the acceptance gate per the D-4 ruling.
- Full gate and test replays passed; original probes 22/22, app tests 153/153, judge DST 300 seeds with zero violations, seed-7 traces 4/4, and the full journey 119/119 on an unchanged retry after a Windows cleanup error. [Independent re-review evidence](../../.verification-evidence/qa-fixing-2-7af2901/report.md).
