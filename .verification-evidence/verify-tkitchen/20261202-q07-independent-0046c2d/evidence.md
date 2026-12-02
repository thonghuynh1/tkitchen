# Issue 07 independent QA

verdict: fail

commit:0046c2d7179139f2c638d5519917d2ed23490ce2

Issue: `C:/Hackathon/tkitchen/.scratch/waiter-board/issues/07-kitchen-reads-board-triggers.md`. Baseline: `d0552886bbbfb71c0bfd4d5db8ecbbb007bdb059`. Windows, Node 22.22.1, Git 2.56.1. The `verify-tkitchen` doctor passed in the isolated `world/home`; the real kitchen was not used. No source files changed. Poteto's Prove It Works principle drove the choice to compare real CLI stdout bytes and observe the committed SQLite rows after two real writer processes, rather than infer correctness from a PRAGMA or unit-test pass.

## Blocking finding: the board insert can silently lose a new ping

`modules/triggers/lib/adapters/store.ts:168-191` reads `MAX(seq)` in one statement then separately executes `INSERT OR IGNORE`. The `event.seq` column is unique, independently of `event.id` (`store.ts:38`). The round writes inside `BEGIN IMMEDIATE`, but standalone `insertEvent` does not.

[Two-process probe](two-writers.mjs) and [transcript](two-writers.log), run-check receipt `b5a280ca-9f5f-479e-99cc-772e903eab3c` (exit 1): both connections open against a fresh initialized SQLite fixture with WAL, `busy_timeout=5000`, and `user_version=1`. The round inserts a new git row at sequence 1 inside `applyRound`. While it is uncommitted, the board process's `insertEvent` reads the previously committed maximum (0). The probe pauses that process at INSERT preparation, without changing any SQL or results, and lets the round commit. Then the board inserts with its already computed sequence 1. It returns normally, but the table holds only the git row and `hasEvent("qa-board-1")` is `false`. Expected: both distinct ids persist. WAL and the busy timeout do not serialize the read with the subsequent write; `OR IGNORE` suppresses the sequence collision as if it were an id duplicate.

Reproduce from the reviewed checkout with `node <evidence-dir>/two-writers.mjs <reviewed-repo-absolute-path> <new-nonexistent-fixture-dir>`. The probe uses the real `applyRound` and `insertEvent` implementations in separate Node processes. A repair should make sequence allocation atomic with the insert and ignore only a repeated event id; the regression check must assert both rows persisted. There is no need to change the schema or export format.

## Acceptance checks that passed

| Check | Observation |
| --- | --- |
| Mixed Trigger reads | Targeted Vitest suites passed (6 tests). Valid git and board rows each decoded their own meta; source filters returned the requested rows; invalid source and string-valued board sequence were rejected as specified. The separate CLI fixture also logged SQL and typed mixed rows. |
| `notices --history` | The parent exited 1 with `bad event meta` on the mixed database. The reviewed commit exited 0 and returned the same 132 stdout bytes as the parent's git-only run. |
| `export --json` and resume | The parent exited 1 with `bad event meta` on the mixed database. The reviewed commit matched the parent's git-only stdout byte for byte (628 bytes), including `tkitchen.export/1` and one event. Resuming the original cursor yielded no reset, the same cursor, and 0 events. |
| Single-connection WAL, timeout, `hasEvent`, duplicate id | Targeted tests passed: `wal`, `5000`, false before insertion, true after it, one row on repeated id. The concurrency probe separately confirmed the PRAGMAs with schema version 1. |
| `npm run verify` gate | Replayed all nine configured constituent commands through `worker.ts run-check` on the pinned commit, as directed. No fresh gate run or `--fresh`. See the replay receipts below. |

[CLI probe](mixed-cli.mjs), [comparison log](mixed-cli.log), and [verification-skill transcript](world/transcript.log). The real CLI produced the git event and dispositions from a bare origin plus two clones, with the repo's fake `gh`. Issue 07 has no CLI board writer, so setup used the store API to stage one valid board fixture. Both revisions read the same isolated file. The adapter fixture did not write to any user database. The CLI logs store stdout and stderr separately.

The unchanged parent has the same tracked `.verification-evidence` files. The prerequisite handoff notes the captain's waiver for the inherited lint diagnostics in those probe files and reports that lint was recorded in a throwaway LF checkout excluding that evidence. The replay verified the recorded gate, not a fresh unmodified-checkout lint result.

| Gate | Replay record |
| --- | --- |
| format | `8901d230-3529-402b-8076-2e0ed4024412` |
| lint | `a7efd25c-279b-4ff2-965c-7bfb97d205ae` |
| lint-guard | `62c8a2a3-4f7a-4e99-8be5-0d4bceed541d` |
| typecheck | `45eb64f1-90ee-4d22-badb-fd2f58cf6f6b` |
| seams | `c3374e1f-0ef7-4f2c-bf71-9d8dd1d3a104` |
| structure | `a4ef2b8e-7013-4276-be96-8e0200a760ef` |
| test (243) | `ceac9008-a9c4-498e-8af0-1d89cb1ed178` |
| test-sim (23) | `e6e650cb-ff2a-4b09-a6f1-4b1c5b6a5c79` |
| build-web | `a54f7a38-a20b-4335-b846-7f6f3d898197` |

## Formal board regression checks

`verify-waiter-board-formal` steps 1–4 passed: [370 model states and 5/5 mutants caught](formal-mutants.log); [2,000-seed sweep](formal-sweep.json) asserted zero violations and positive coverage in each counter; conformance for seeds [1](trace-1.log), [7](trace-7.log), [42](trace-42.log), [1234](trace-1234.log), [99999](trace-99999.log). The two seed-42 traces had identical SHA-256 `53EE5A7D0D0A539A00481542821101C5043BC6DA6AB1CBAF1E3CDA0B3E30D745`. The step-5 guard-break probe was not run: it applies product source patches, outside the QA authority. None of the model's synced product or board-sim files changed in this commit. Those invariants do not cover `KitchenStore`'s two-process write path and do not negate the failed concurrency probe.

Throughput checkpoint: n/a, read-only investigation. `vt cleanup` finished and preserved the transcript. The reviewed worktree remained clean.
