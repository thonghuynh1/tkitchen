# Issue 07 independent re-review

verdict: fail

commit:f73c1977e9f2ce6d485ef3690886f4a259746b62

## Blocking finding: the shared store can fail to open on simultaneous first startup

The earlier silent loss of a new board ping is fixed. A separate startup race still prevents two processes from using the shared store on first launch. Issue 07 requires the store to support `serve` and `board`; issue 08 explicitly opens that same database when the board starts, not after the first successful serve round. There is no required startup order in either issue.

[Cold-start probe](cold-open.mjs) launches two unmodified Node processes, each with the real `KitchenStore`. An IPC barrier releases both writers to open a previously nonexistent `kitchen.db`. They take the same paths as the future writers: one uses `applyRound` with a git event, the other `insertEvent` with a board event. The probe expects both opens to finish and both rows to persist. It failed in [6 of 8 attempts](cold-open.log) and [5 of 8 on a second run](cold-rerun.log). Either writer can lose. In the second run four opens failed with SQLite code 5 (`database is locked`) at `modules/triggers/lib/adapters/store.ts:50`, where WAL mode is attempted before the busy timeout is installed. One open failed with `table event already exists` at line 57: both constructors can read `user_version=0` before either obtains the transaction that creates the schema. After each failed open, only the successful writer's row existed. No SQLite instrumentation or synthetic SQL faults were used.

Replay from the reviewed checkout: `node <evidence-dir>/cold-open.mjs <reviewed-repo-absolute-path> <new-nonexistent-fixture-dir>`. Run-check receipts: `4def268a-f020-4bc7-a7d2-3ab099e46647` and `39d657d8-2e7f-4a51-aa1c-4e11d9c3824b`, both exit 1. To unblock, make the WAL setup tolerant of concurrent first opens and serialize the version check with schema creation. Verify without preinitializing the database; the checked-in concurrent-writer test currently preinitializes it.

## Prior finding resolved

The same deterministic two-process probe was run fresh on both revisions, using the archived `0046c2d7179139f2c638d5519917d2ed23490ce2` source for the baseline. On the [baseline](race-baseline.log), only the git row at `seq=1` survived and `hasEvent(board)` was false, exit 1. On the [repair](race-repair.log), git persisted at `seq=1`, board at `seq=2`, and `hasEvent(board)` was true, exit 0. Both runs observed WAL, a 5,000 ms busy timeout, and schema version 1. The probe suspends the board process just before preparing its event INSERT while the git round commits. The original probe's log says `MAX(seq) already read`; that describes only the baseline. At the repair commit the read happens inside the INSERT, after the barrier. Poteto's Prove It Works principle drove the use of committed rows as the success check, not process exits or the presence of a timeout.

## Must-not-break and gate

- [Focused Vitest](focused.json): 7 passed. Includes source-aware parsing and filtering, bad-source and bad-meta rejection, duplicate-id dedupe, correct PRAGMAs and `hasEvent`, and the checked-in two-writer regression test (80 rows from two processes against an already initialized database, sequences 1–80).
- [Verify-tkitchen mixed-data journey](mixed-cli.log) and [CLI transcript](world/transcript.log): the doctor passed on an isolated kitchen home. A real git round generated the git event; one valid board fixture was staged through `KitchenStore`. The real CLI on this revision matched the git-only baseline (parent `d0552886bbbfb71c0bfd4d5db8ecbbb007bdb059`) byte for byte for `notices --history` (132 bytes) and `export --json` (628 bytes, `tkitchen.export/1`, one event). Resuming the original git cursor produced zero events without reset. The older CLI failed on the mixed database as expected. The verification cleanup completed.
- All nine `npm run verify` constituents replayed successfully at the pinned commit, as directed. `--fresh` was not used. The lint guard was green; the configuration-only head commit limits new excludes to `.scratch` and verification artifacts, has the `Lint-approved-by: Thong` trailer, and does not modify the lint baseline or gate commands.
- Read `verify-waiter-board-formal`. No synced board or `sim/` files changed in the repair range, so no fresh formal sweep was required. The replayed sim gate covers the existing tests; the bounded board model does not cover initializing a multi-process SQLite file.

| Gate | Replay receipt |
| --- | --- |
| format | `ce237233-298e-4cff-9f01-c76a8ba3e219` |
| lint | `78140fa9-5605-4198-a88d-4915b2f5b1c4` |
| lint-guard | `d48bba1a-6004-4c22-8523-7b94a7199cbf` |
| typecheck | `7d9f1d9e-40ea-488f-8618-d4e4071df67b` |
| seams | `ec37a5a3-93df-4d7b-867d-9510f11dcc64` |
| structure | `7b7c7f9d-56a5-49f7-a290-e8df9f525ab2` |
| test | `870734ea-d40f-41a2-ba3a-5899f23ee5da` |
| test-sim | `2efa2162-4edc-4341-9265-1e71d00eb2a6` |
| build-web | `cded50b2-aaef-44f5-b713-11e58bc11997` |

Throughput checkpoint: n/a, read-only investigation. The reviewed worktree stayed clean. No source changes or repair attempts.
