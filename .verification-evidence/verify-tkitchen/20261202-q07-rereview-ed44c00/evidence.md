# Issue 07 independent re-review

verdict: pass

commit:ed44c00e5c08ff00a85bc67abc9e4620f3574a50

## Cold-start repair

The same two-process cold-start probe was re-run on Windows with Node 22.22.1. Both processes receive a start signal before they open the previously nonexistent `kitchen.db`. They use the real `KitchenStore`, one writing via `applyRound` and the other via `insertEvent`. The probe does not substitute SQL or inject faults. It checks both process results and the rows committed to disk. Poteto's Prove It Works principle drove that choice: a successful return is not a substitute for the persisted event.

| Revision | Result | Evidence |
| --- | --- | --- |
| `f73c1977e9f2ce6d485ef3690886f4a259746b62` (source archived from Git) | 4 of 8 attempts failed. Three returned `database is locked` at WAL setup, one returned `table event already exists` at schema creation. | [Baseline log](cold-baseline.log), receipt `67f05e5a-31fa-42ae-82f6-29bf12a9fe16` |
| `ed44c00e5c08ff00a85bc67abc9e4620f3574a50` | 16 of 16 attempts passed across two runs. Each writer observed schema version 1; every database retained both the git and board rows. | [First run](cold-repair.log), receipt `5fa56164-ff44-4e86-99bc-91a2c99486c9`; [repeat](cold-repeat.log), receipt `f510da9e-b6d7-478c-b8b4-c29b8f32fd78` |

The fix installs the busy timeout before WAL setup, retries transient SQLite busy errors on the WAL switch, and re-reads `user_version` under `BEGIN IMMEDIATE` before creating the schema. It does not change the schema. The new checked-in regression starts both writer processes without a preinitialized database and asserts schema version 1, all 80 rows, and sequences 1–80.

Replay: `node ../20261202-q07-rereview-f73c197/cold-open.mjs <reviewed-repo-absolute-path> <new-nonexistent-fixture-dir>` from this evidence directory. The probe is a cold-start regression check under the sampled schedules, not a guarantee under arbitrary long external locks.

## Issue 07 acceptance and regressions

- [Original sequence race replay](sequence-race.log) still passes. In the forced two-process interleaving, git persisted at sequence 1 and board at sequence 2; `hasEvent(board)` returned true. The log label `MAX(seq) already read` describes the old code, not the repair. The probe still pauses at INSERT preparation; sequence allocation now happens inside the statement. The fixture reports `wal`, `busy_timeout=5000` and schema version 1.
- [Focused Vitest](focused.json): 7/7 passed, including the cold-start test, source-aware parsing and filtering, wrong-source and bad-meta rejection, duplicate-id dedupe and `hasEvent`, notices history, and export cursor behavior.
- [Mixed-data CLI comparison](mixed-cli.log) and [verify-tkitchen transcript](world/transcript.log): the doctor passed in an isolated home. Real `tkitchen round` and Git generated the git row; the store API staged one valid board fixture. On the mixed database, notices history (132 bytes) and export (628 bytes, schema `tkitchen.export/1`) matched the older CLI's git-only output byte for byte. The original cursor resumed with no reset and zero events. The older CLI again failed on mixed data as expected. The run used no live kitchen and cleanup completed.
- [Recorded gate](gate-replays.log): all nine `npm run verify` constituents replayed successfully on the pinned commit. No `--fresh` or fresh aggregate run, as directed. The gate recorded 244 tests and 23 simulation tests, and the lint ratchet stayed within baseline.
- `verify-waiter-board-formal` was read; no covered board or `sim/` source changed in this repair, so no additional formal run was needed. The board model does not prove SQLite startup behavior.

The reviewed worktree stayed clean. No source edits or repair attempts. Throughput checkpoint: n/a, read-only investigation.
