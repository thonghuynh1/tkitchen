# Issue 08 QA re-review: Waiter mailbox recovery

verdict: pass
commit:4899c4f4c310d155cfb4e92a8f90c8182f0759f8

The repaired board delivered exactly one Waiter ping after a restart before the retry deadline. No second restart, message, or manual wake was needed.

## Before and after on the real board

`run-repro.ps1` ran the same `mailbox-probe.mjs` against archived source for the failing commit and then the clean pinned worktree. Both runs used the actual CLI, real HTTP and SQLite, fake GitHub OAuth from the CLI verification skill, separate throwaway `TKITCHEN_HOME` directories, and no `tkitchen serve`. The probe held a Kitchen write lock for one failed insert and rolled the transaction back with no data changes, killed the board, and checked that the new board was ready before the saved `due_at`. It then observed storage after the deadline without posting anything else.

| Build | Board ready before `due_at` | After deadline, no further writes | Probe |
| --- | ---: | --- | --- |
| `40ce500f15315ea5d11f2ba739ddedac76ec6594` | 731 ms | 0 pings, letter still pending at `due_at` + 2 s. A second restart delivered 1. | Exit 2; `baseline.log`, receipt `abbb6069-bb66-4424-a8a1-61f3305edf8c` |
| `4899c4f4c310d155cfb4e92a8f90c8182f0759f8` | 776 ms | 1 ping, letter delivered 7 ms after `due_at`. No second restart. | Exit 0; `treatment.log`, receipt `7bf85ad5-eb3e-44eb-a7ac-378892f010bd` |

Both controls passed on the repair. Healthy plain chat produced no letter; a healthy mention produced the full expected ping, including its independently recomputed key, and a later restart left the full ping row unchanged. A short lock without a restart retried successfully and wrote one ping. SQLite snapshots show `attempts=1` on both retry paths. The probe stops its own processes in cleanup.

## Checks

- **15 focused Vitest tests passed fresh** across chat, deliverer, board HTTP, git-only notices/export and board Trigger storage. This includes atomic rollback on a failed letter insert, repeated wake dedupe, and the new future-deadline tests.
- **Waiter formal checks:** 300 of 300 seeded deliveries and zero violations in the pinned gate replay. Fresh seed-7 trace generation and guard checks passed (2 tests); all nine trace steps conformed to the mailbox model. The simulation temp root had zero entries. See `trace-7.jsonl` and `formal-trace.log`.
- **Repository gate:** all nine `npm run verify` constituents passed via `run-check` replay at the exact pinned hash. No fresh rerun of the already-proven gate commands. See `gate-replay.log`.

## Code and remaining test gap

Startup still invokes `wake()` from `modules/cli/lib/adapters/run.ts:231`. The deliverer now finds the earliest pending deadline in `modules/chat/lib/adapters/sqlite-store.ts:170` and arms a timer from `modules/waiter/lib/deliverer.ts:66` even when no letter is due yet. The simulation drain no longer wakes the deliverer manually.

The new checked-in HTTP test calls `starter.wake()` itself (`modules/board-http/tests/waiter-ping.test.ts:236`). This is useful scheduler coverage, but it would not catch removal of the production startup call. The saved real-CLI regression probe covers that path independently; wiring this probe into the automated gate would preserve the protection beyond this review. No source edits or worktree changes.

Poteto's Prove It Works principle led to using the same live probe on both commits rather than substituting the scheduler test for startup proof. Throughput checkpoint: n/a, read-only investigation.
