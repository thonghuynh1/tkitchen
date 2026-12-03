# Captain handoff: issue 16 (judge router answers pings) - qa16 repair bound

Written 2026-12-03. Run 5ec83729-1e46-4c20-846b-000e21d77997 was stopped by the user after the 3-round QA repair bound was exceeded. qa16 verdict: fail at 8deddf7.

## Workspace

- Feature branch feature/waiter-slice-3, worktree C:/GitRepos/worktrees/tkitchen/tstack-1a658eaf.
- Captain project p-c42e50d8; evidence root C:/Hackathon/tkitchen/.verification-evidence.
- mergeAuthorized: false.

## Where it stands

- qa16: fail at commit 8deddf7d45b5bdf37de4e9de10ca47fa00e96a1e
- fix-qa16 round 3 at the same commit: session setup after takeHold is one guarded unit; abandonStart releases the hold and resets labels on ordinary writeThinking or startSession failure.
- All nine gates are proven at 8deddf7, but QA judges the behaviour wrong.

## Remaining findings

1. The previous single startSession failure reproduces before the repair and now leaves the ping received after it.
2. One real board.db write lock still leaves the first of two pings thinking with no session or runner call after the lock clears, because both compensation writes hit SQLITE_BUSY.

## Evidence

- .verification-evidence/qa-16-8deddf7/verdict.md (fail verdict, per-criterion evidence, 300-seed sweep, formal replay)
- .verification-evidence/evidence-fix-qa16.md (round 1)
- .verification-evidence/evidence-fix-qa16-r3.md (round 3)
- .verification-evidence/handoff-16-qa16-repair-bound.md (same handoff, kept with the evidence)

## Pick up here

1. Read modules/judge/lib/router.ts around takeHold, startSession, abandonStart, and the SQLITE_BUSY compensation write path.
2. Reproduce both findings with the qa16 probe before changing anything.
3. Decide: allow one more repair round (resume the run) or hand the failure injection to a human review.
4. If repairing: make the compensation writes tolerate SQLITE_BUSY so a locked board.db cannot leave a ping in thinking, and keep the startSession failure path consistent with what was delivered.
5. Re-run the qa16 probe and npm run verify; record all nine gates with run-check.

## How to resume the run

tstack resume runId=5ec83729-1e46-4c20-846b-000e21d77997 (the captain offers this after a stop).
