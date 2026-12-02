# Issue 10 independent re-review

verdict: pass
commit:1efeb53794dba1135ac3a64370d50b5cf5dcadca

Goal: recheck the real give-up deadline, five-try DST coverage, and observed Retry trace without breaking delivery, authorization, or idempotency.

## Before and after on the real CLI

Ran the identical `probe.mjs` (SHA-256 `B3D2C15970EBAC570945D435A574A25AFD322504B56211E2A0B9345159DDD097`) on the repaired commit in a fresh `TKITCHEN_HOME`. Baseline is the independent probe on the prior dispatch at `8c91d0496a52142db232e938454834fddd85e9f9`, `../20261202-q10-8c91d04-independent/live-lock-retry-r2.log`. Both drives ran the real board on loopback with an ephemeral port and fake GitHub OAuth, no `serve`, a real WAL write lock (`BEGIN IMMEDIATE`, then `ROLLBACK`), and read-only DB snapshots. Doctor passed on the new world.

| Observation | Baseline | Repair |
| --- | --- | --- |
| Status after a 21 s lock | Pending, 3 attempts, no Trigger | Failed, 5 attempts, no Trigger |
| After unlocking without Retry | Delivered at 23.544 s | Still failed, no Trigger |
| Continuous lock, fifth failure | Observed at 42.538 s | Observed at 15.126 s, with earlier attempts observed at 0.004, 1.059, 3.035, and 7.067 s |
| Member Retry after give-up | `202`, one Trigger | `202 {"ok":true,"status":"sending"}`, the same entry and letter, attempts reset to 0, one Trigger with the original deterministic id |

The live probe sampled SQLite status every 75 ms during the continuous lock. The timing difference is consistent with the board's inbox now using a zero SQLite busy timeout rather than waiting up to five seconds during each attempt. The default non-board store still reports a 5,000 ms timeout and passed the two-writer test. Repeating the original Order slip returned `200` with the same entry and no extra Trigger. Eight bad Retry requests returned the expected 403/404/405/409 responses; full `messages`, `waiter_delivery`, and `event` rows were unchanged across each request. The probe exited 0 and stopped its own board PID. See `live-lock-retry.log` and `doctor.log`.

## Acceptance checks

- **Five failures and INV-009:** 14 focused tests passed, including five failures with both outcomes of the kitchen existence read, the simulated crash-after-write regression with one real SQLite Trigger, startup scheduling of a not-yet-due letter, board Retry and rejection tests, and the KitchenStore contention checks. See `focused.log`.
- **Five-try DST:** Both ordinary and broken-guard runs take the five-try default. The fresh 300-seed run delivered 300 with zero violations. It recorded 15 seeds with give-up, 15 with Retry delivery, and 75 with crash-after-insert. The skip-giveup-check control is required to hit INV-009 and passed that anti-vacuity test. The isolated temp root was empty. See `waiter-sweep.log`, `temp-after.txt`, `sim/runner/waiter-runner.ts:124,420,497`, and `sim/waiter.sim.ts`.
- **Observed formal trace:** The bounded scripted trace invoked with `DST_SEED=11` uses two tries intentionally. It contains a give-up step and reads actual letter status, attempts, and Trigger count at the requeue, insert, and delivered callbacks. Those snapshots show `pending, 0 events` → `pending, 1 event` → `delivered, 1 event`. The formal checker accepted all 10 steps; the model checked 753 states and 1,648 transitions. See `waiter-trace-11.jsonl`, `waiter-conformance.log`, `mailbox-model.log`, and `sim/runner/waiter-runner.ts:147–172,582,617–652`. The trace is a bounded scenario, not a claim of exhaustive product behavior.
- **Repository gate:** All nine `npm run verify` constituents replayed successfully at exactly `1efeb53794dba1135ac3a64370d50b5cf5dcadca`. The bundled gate was not rerun, as directed. Only focused checks, the explicit five-try sweep, and trace generation used `--fresh`, to observe independent test execution, seed coverage, cleanup, and a newly generated trace. All commands ran through Tstack `run-check`. See `gate-*.log` and `exits.txt`.

The pinned worktree was clean before and after. No source files were edited or merged, and no real Kitchen home was used.
