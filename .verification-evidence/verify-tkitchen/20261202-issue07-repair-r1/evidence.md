# Issue 07 repair round 1 evidence

- Branch: feature/waiter-slice-2
- Repair commit: 3cb66e3 fix(triggers): allocate event seq inside the insert
- Lint-scope commit: f73c197 chore(checks): skip scratch and verification folders in every verify tool (trailer: Lint-approved-by: Thong)
- Gate worktree: C:/tmp/lf-verify-i07-r1 (LF, detached at f73c197, pristine checkout, .verification-evidence present, nothing deleted; removed after the run)

## Blocking finding fixed

QA's two-process probe showed insertEventRow read MAX(seq) in one statement and inserted in another, so a board insert could claim the same seq as an uncommitted git round; INSERT OR IGNORE then dropped the distinct board Trigger while returning success.

Fix (modules/triggers/lib/adapters/store.ts): the seq is allocated inside the INSERT itself,
INSERT OR IGNORE INTO event (id, seq, ...) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM event), ...),
so allocation and insert are one atomic statement, in and out of applyRound transactions. INSERT OR IGNORE now only suppresses a repeated event id.

Regression test: modules/triggers/tests/board-trigger.test.ts "two writer processes keep every distinct Trigger with its own seq", with fixture modules/triggers/tests/fixtures/concurrent-writer.mjs. Two child processes insert 40 distinct board Triggers each against one kitchen.db; the test asserts 80 rows, both first ids present via hasEvent, and seqs exactly 1..80.

Proof:
- npx vitest run modules/triggers/tests/ -> 5 passed.
- QA's own probe re-run against the fixed worktree: node <q07 evidence>/two-writers.mjs <repo> <tmp> -> final rows [{seq 1, git}, {seq 2, board}], hasEvent(board) true (was: only the git row, hasEvent false).

## Lint scope change (user-approved, separate commit f73c197)

.scratch, .verification-evidence and .verification-skills are excluded from the checks that scan them:
- .oxlintrc.json ignorePatterns: .scratch (existing) + .verification-evidence + .verification-skills.
- .oxfmtrc.json ignorePatterns: .verification-skills/** added (the other two already present).
- vitest.config.ts exclude: .verification-skills/** added (the other two already present).
The other gate tools never scanned these folders: typecheck includes only modules, index.ts, sim, scripts/tests, deploy and src; seams cruises only modules, index.ts, src, sim, scripts, deploy, fixtures; verify:structure collects only modules; build:web bundles src. lint-baseline.json untouched (no baseline entry names these folders). .tstack/checks.json untouched: every command is scoped in its tool, so no command needed editing there. The commit carries the trailer Lint-approved-by: Thong, and lint:guard holds.

## Gate at f73c197 (all nine, each through worker run-check, pristine LF worktree)

- format:check PASS (all matched files)
- lint PASS (ratchet holds: 157 diagnostics, none above lint-baseline.json)
- lint:guard PASS (holds since afb1c9c)
- typecheck PASS
- seams PASS (215 modules, 816 dependencies)
- verify:structure PASS
- npm test -- PASS (38 files, 244 tests)
- test:sim PASS (7 files, 23 tests; board DST 200 seeds violations=0; round 200 seeds violations=0)
- build:web PASS

Two earlier full npm run verify attempts at this commit failed only on known timing flakes (headless-browser E2E wait and the lock delayed-takeover schedule race, 243-244 of 244 passing); the individual gate run above passed all nine, including both of those suites.

Unresolved: none for issue 07. The earlier captain note stands: the tracked fix-slice-1 probe files still exist in the repo; they are now simply out of lint scope, as the user approved.
