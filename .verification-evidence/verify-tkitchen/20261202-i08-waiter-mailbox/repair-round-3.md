# Issue 08 repair round 3 — restart before the retry deadline strands the letter

Finding (q08 on `40ce500`): after a short kitchen lock, restarting the board before the retry deadline left the letter pending with zero pings. `wake()` only processed due letters and the only timer was armed in the failed-delivery path, so the restarted board never replaced the lost timer.

## Fix

- `WaiterMailbox` gains `nextPendingDueAt()`; `SqliteChatStore` returns `MIN(due_at)` over pending letters.
- `Deliverer.wake()` now ends with `scheduleNext()`: it arms one Scheduler timer for the earliest pending letter (deduplicated by due instant) and wakes when it fires. The per-failure sleep in the insert path is gone; the same scheduling covers the failure case, because `recordFailure` sets the next `due_at`.
- The DST drain no longer calls `wake()`: after faults stop it only pumps the scheduler and advances the virtual clock, so the sweep exercises the same startup/timer rule as the real board.

## Regressions (red without the fix, green with it)

Removing the `scheduleNext()` call makes 3 tests fail, including both new ones:

- `modules/waiter/tests/deliverer.test.ts` → `schedules a not-yet-due letter on wake and delivers it when the timer fires`: wake at T with `due_at = T+5000` arms exactly `[5000]`, delivers after the timer fires.
- `modules/board-http/tests/waiter-ping.test.ts` → `pending letter with a future retry deadline is delivered on board start without another wake`: seeded pending letter with deadline 250 ms ahead, one startup wake, polls to 1 board row and a delivered letter; no second wake, restart, or post.

## Real CLI proof

Re-ran the reviewer's probe unchanged against this worktree:

```text
node C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q08-40ce500/mailbox-probe.mjs
exit: 0
```

Scenario `short-lock-restart-before-due`: board restarted 695 ms before `due_at`; at the deadline the letter was `delivered` (`delivered_at` 4 ms after `due_at`) with exactly one board ping, no further writes. The healthy, no-restart short-lock, and restart-after-delivered controls also passed.

## Checks

- `DST_SEEDS=300` waiter DST: pass (timer-only drain).
- `DST_SEED=7` trace + formal CLI on `mailbox.mjs`: `Trace conformance PASS (9 steps)`.
- `npm run verify` via `worker.ts run-check`, plus the nine individual gate checks at the repair HEAD.
