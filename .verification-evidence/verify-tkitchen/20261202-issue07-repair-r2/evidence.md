# Issue 07 repair round 2 evidence

- Branch: feature/waiter-slice-2
- Repair commit: ed44c00 fix(triggers): tolerate concurrent first opens of kitchen.db
- Gate worktree: C:/tmp/lf-verify-i07-r2 (LF, detached at ed44c00, pristine; removed after the run)

## Blocking finding fixed

QA's cold-open probe launched two real KitchenStore processes against a nonexistent kitchen.db and most opens failed: SQLITE_BUSY at the WAL pragma, or "table event already exists" from racing schema creation.

Fix (modules/triggers/lib/adapters/store.ts, KitchenStore constructor):
- PRAGMA busy_timeout = 5000 now runs before PRAGMA journal_mode = WAL.
- The WAL switch is retried on SQLITE_BUSY (errcode 5) for up to 200 attempts, 25 ms apart (about 5 s, matching the busy timeout), because the journal_mode pragma returns busy immediately instead of waiting on the busy handler.
- Schema creation runs under BEGIN IMMEDIATE with user_version re-read inside the transaction, so the second opener waits, then sees version 1 and creates nothing.

Regression test: the checked-in two-writer test no longer preinitializes the database. Both child processes (modules/triggers/tests/fixtures/concurrent-writer.mjs) signal ready and wait on a start file, then open the same nonexistent kitchen.db released simultaneously; the test asserts both exits succeed, user_version 1, 80 rows, and seqs exactly 1..80.

Proof:
- npx vitest run modules/triggers/tests/board-trigger.test.ts, 5 consecutive runs: 3 passed each.
- QA's cold-open probe re-run against the fixed worktree, 8 invocations of its 8-attempt sweep: cold-start failures 0/8 every time (64 attempts total, every writer ok, rows [board, git] or [git, board]).
- Targeted suite after the final lint fixes: 3 passed.

## Gate at ed44c00 (all nine, each through worker run-check, pristine LF worktree)

- format:check PASS
- lint PASS (ratchet holds: 157 diagnostics, none above lint-baseline.json)
- lint:guard PASS
- typecheck PASS
- seams PASS (215 modules, 818 dependencies)
- verify:structure PASS
- npm test -- PASS (38 files, 244 tests)
- test:sim PASS (7 files, 23 tests; board DST 200 seeds violations=0; round 200 seeds violations=0)
- build:web PASS

One gate attempt was discarded before it counted: reusing the LF worktree with the default autocrlf=true had rewritten two files as CRLF on checkout. They were restored with autocrlf=false, format re-verified, and the recorded run above is on the clean tree.

Unresolved: none for issue 07.
