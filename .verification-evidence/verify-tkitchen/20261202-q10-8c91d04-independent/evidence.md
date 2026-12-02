# Issue 10 independent QA

verdict: fail
commit:8c91d0496a52142db232e938454834fddd85e9f9

## Findings

1. **D23 / W3: real SQLite contention stretches the give-up window to 42.5 s.** D23 calls for five tries with backoffs of 1, 2, 4, and 8 seconds, about 15 seconds total. The published W3 recipe expects a lock longer than 15 seconds to leave a failed letter eligible for Retry. With a real WAL write lock held for 21,009 ms, the letter still had `status=pending`, `attempts=3`, and no Trigger. Unlocking then delivered the ping at 23,544 ms without Retry. In the continuous-lock control, completed failed writes were observed at 5,465, 11,985, 19,534, 29,027, and 42,538 ms. Only the fifth left the letter `failed` with no Trigger. The board uses `KitchenStore` at `modules/cli/lib/adapters/run.ts:144`; its `PRAGMA busy_timeout = 5000` at `modules/triggers/lib/adapters/store.ts:59` applies to each synchronous write. `modules/waiter/lib/deliverer.ts:102` adds the next delay after the write returns. Make the board's inbox attempt promptly and keep the separate WAL existence read. Check both sides of the deadline on the real CLI without changing the git-round store's contention policy.
2. **The 300-seed sweep doesn't run the five-try contract.** `sim/runner/waiter-runner.ts:132` passes `maxTries: 2` unconditionally. Both `runWaiterSeed` (line 358) and the broken-guard runner (line 428) use that constructor. The issue 10 contract reserves two tries for trace mode only. Keep two for bounded model alignment and run the sweep and crash/long-lock controls at five. Count and assert coverage for give-up, successful Retry, and INV-009's inserted-before-crash case so a green sweep demonstrates those paths.
3. **The passing trace doesn't observe the Retry transitions it presents.** At `sim/runner/waiter-runner.ts:541–550` the scenario calls `world.memberRetry()` once, which synchronously wakes the deliverer; it then supplies hardcoded `pending`, `attempts: 0`, and `triggerRows: 0` or `1` for the `memberRetries` and `deliverInsert` frames. The conformance CLI accepted those supplied frames, not observations at the requeue, write, and mark boundaries. Trace instrumented observations at those boundaries instead of reconstructing them from the terminal state. The test invocation sets `DST_SEED=11`, but the scripted trace creates `WaiterWorld(7, null)` at line 506 and does not consume that env value.

## Acceptance checks

| Check | Result | Artifact |
| --- | --- | --- |
| Five failures, absent/present kitchen read | Focused virtual-clock test passed (0, 1, 3, 7, 15 s cumulative), but the real W3 deadline failed as above. | `issue10-tests-fresh.log`, `live-lock-retry-r2.log` |
| Insert, simulated crash, long lock, one Trigger | Focused regression passed. It simulates the crash and insert failures, and reads the real SQLite Trigger. The DST guard control detects a false kitchen read as INV-009 at its two-try bound. | `issue10-tests-fresh.log`, `waiter-sweep-fresh.log` |
| Member Retry | Real CLI: Alice received `202 {"ok":true,"status":"sending"}` after lock release. The same entry and letter delivered with attempts reset to 0, and exactly one board event with the original computed Trigger id. The same Order slip replayed as `200` with the original entry and did not duplicate the ping. | `live-lock-retry-r2.log` |
| Retry rejections | Real CLI: pending, delivered, no mention, and unknown entry returned 409; stranger 403; archived and unknown card 404; GET 405. Full `messages`, `waiter_delivery`, and `event` rows matched before and after each rejection. | `live-lock-retry-r2.log` |
| 300-seed long-lock/Retry sweep | Fresh run: 300 delivered, zero violations, skip-giveup-check control caught, and the isolated sim root was empty afterwards. Does not prove the required five-try DST path (finding 2). | `waiter-sweep-fresh.log`, `temp-after.txt` |
| Give-up and Retry model conformance | Model passed: 753 states, 1,648 transitions. Checker accepted all 10 trace steps and the trace contains `deliverFails` with a failed letter plus `memberRetries`. Retry intermediates were supplied rather than observed (finding 3). | `mailbox-model.log`, `waiter-trace-11.jsonl`, `waiter-conformance.log` |
| Repository gate | All nine `npm run verify` constituent checks passed via exact Tstack replay at the reviewed hash, as directed. The bundled gate was not run a second time. | `gate-*.log`, `exits.txt` |

## Environment and replay

- Reviewed the pinned worktree at `C:/GitRepos/worktrees/tkitchen/feature--waiter-slice-2`. Confirmed HEAD and clean worktree before and after the drive. No source edits or merges.
- Used the registered tkitchen and waiter-board-formal verification skills and Poteto Mode. `doctor-r2.log` verifies the isolated evidence home. The board listened on an ephemeral loopback port; fake GitHub OAuth was the only stand-in. No `serve` process. The fault acquired and rolled back a SQLite `BEGIN IMMEDIATE` transaction without writing rows. SQL evidence is from read-only connections. The test stopped only its own board PID.
- `probe.mjs` drives the real CLI and exits 1 for the observed timing mismatch after recording all Retry checks. For a repeat, pass a **new** evidence world directory after `vt.mjs new` and `doctor`; don't reuse the populated database under `live-r2`.
- The initial live attempt stopped on the probe's wrong expected invite status; that setup error is not a product finding. `live-lock-retry-r2.log` is the corrected run. An earlier PowerShell `--fresh` wrapper error was corrected before the fresh tests ran.
- Used `--fresh` only for the focused waiter/HTTP checks and explicit 300-seed sweep so independent execution and local cleanup were observed rather than replayed. All nine required gate commands used replay without `--fresh`.
