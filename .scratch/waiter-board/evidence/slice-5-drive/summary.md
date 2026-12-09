# Slice 5 plans-move drive — `25e3c58`

Run: `.verification-evidence/verify-tkitchen/20261209-094542-plans-move/`.
Command: `node .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs`.
Journey exit 0: **6 PASS, 0 FAIL, 4 CLI BLOCKED**. A fallback pass does not clear a CLI block.

| Check | Real CLI | Integration fallback |
| --- | --- | --- |
| P1 | **PASS** loopback bind, public 404/internal 401, bogus `plan load` exits 1. **BLOCKED** at opening the first plan/queuing work: signed-in owner posts `@waiter`, sees no waiter, plan/work/run counts stay zero. `transcript.log`, `board.log`. | **PASS** 13 tests, `p1-integration.log`: `tk-cli.test.ts` drives real CLI subprocesses against a fixture listener; `tk-server.test.ts` covers authenticated HTTP lifecycle, step routes and scope. |
| P2 | **BLOCKED** before planner save/verifier start; no public owner approval/hand-over entry either. | **PASS** 5 tests, `p2-integration.log`: `plan-router.test.ts` and `board-plans-wiring.test.ts`, mechanical transitions and planner note; does not replay every clean run's note. |
| P3 | **BLOCKED** before starting a worker to kill/finish, adding a question during a run, or observing a scripted judge. | **PASS** 25 tests, `p3-integration.log`: dispatcher kill/concern with fake launcher, router findings/question timing and judge handoff. No dedicated reviewer `changes_requested` wake assertion. |
| P4 | **BLOCKED** before creating pre-crash runs, dispatcher Triggers or a pending plan outbox to test restart/replay/readers. | **PASS** 21 tests, `p4-integration.log`: startup sweep, overlap and cap, outbox replay and git-only store filtering. Not byte-for-byte reader CLI output. |

No product regression reproduced; wiring gaps: worker verbs in `modules/cli/lib/parse-tk.ts:28` assume an existing plan/token; board composition in `modules/cli/lib/adapters/run.ts:341–356` exposes no owner plan lifecycle. `modules/cli/lib/adapters/board-judge.ts:42` selects NotReady or Pi, not a scripted runner. `modules/cli/lib/adapters/board-plans.ts:86–94` does not expose the constructor's worker-terminal override to the CLI. The journey did not seed databases, run a model or spawn a worker; its one board child was stopped and awaited by PID (see transcript).

Full gate: `pnpm run check` **`RESULT: PASS`** (exit 0, `gate-retry.log`). The first run (`gate.log`) failed only `config-file.test.ts:15`: setting `TMP`/`TEMP` below the checkout made the supposedly non-git fixture discover the checkout's `.git`. The focused retry and full retry using normal OS temp both passed (`config-file-outside-repo.log`, `gate-retry.log`). The unmodified full gate includes the existing visible `pwsh` launcher contract test with a scripted stand-in; the journey itself opens no terminal window.
