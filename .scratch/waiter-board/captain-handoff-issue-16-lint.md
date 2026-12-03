# Captain handoff: issue 16 lint baseline, 2026-12-04  
  
## State  
- Branch feature/waiter-board in F:/MyWork/tkitchen, local only, nothing pushed. mergeAuthorized false.  
- c64dd7f is the issue 16 fix: abandonStart tolerates SQLITE_BUSY, retries on 1s/2s/4s/8s/30s, schedules a fresh drain. Engineer evidence: .verification-evidence/fix-16-e7bc8f30/evidence-fix-16.md. Not independently verified.  
- 56d2117 is the fix merged with the pnpm/oxlint toolchain. Full pnpm run check there: types seams structure knip format canaries sim web PASS; lint FAIL with 28 ratchet regressions in modules/judge/lib/router.ts and router.test.ts; tests had 2 timeouts under load, modules/cli/tests/pr-base.test.ts and reflog-base.test.ts, which pass alone 8/8.  
- 3ff2c2a and 61c536a were committed on the branch at 00:31 and 00:32 before run ed2c3da1 started, not by the run. Author not confirmed. 3ff2c2a changed 28 lines of lint/baseline.json. 61c536a edited .oxlintrc.json and .oxfmtrc.json to ignore every dot folder and removed 79 baseline lines.  
- c770c45 is engineer lint-16: Bring judge router lint counts back to baseline. Touches only router.ts and router.test.ts. NOT verified: lint pass, behaviour unchanged, full check.  
  
## Why the run was stopped  
The user stopped run ed2c3da1. The 28 regressions in the brief were measured against the OLD baseline. 3ff2c2a changed that baseline and 61c536a changed the lint config before the engineer started, so the brief likely targeted wrong numbers and c770c45 may rewrite code that no longer needed it. Treat c770c45 as suspect: check whether lint passes WITHOUT it before keeping it.  
  
## Next steps  
1. Ask the user whether 3ff2c2a and 61c536a are theirs and intended.  
2. In F:/MyWork/tkitchen run pnpm run check --job=lint at 61c536a, then at c770c45. If 61c536a already passes, revert c770c45 and keep the smaller c64dd7f code. If only c770c45 passes, keep it.  
3. Prove issue 16 behaviours: router tests, real board.db BEGIN IMMEDIATE lock probe, a single startSession failure leaves no ping in received.  
4. Run full pnpm run check; rerun the two CLI tests alone if they time out.  
5. Never edit lint config or baseline without user approval. Lint crashes inside git worktrees with unknown rule no-unsafe-class-instance-assignment, cause unexplained, so verify in the primary checkout.  
6. Ask the user before pushing. Ask whether to update AGENTS.md npm run verify to pnpm run check, and whether to remove unused worktrees tstack-e7bc8f30 and tstack-ed5d4bbb.  
  
## Runs  
e375060d stopped: fix-16 done, qa-16 failed twice. ed2c3da1 stopped: lint-16 and qa-lint-16 lost. 5ec83729 and af4a90b8 are old and stopped.  
  
## Update 2026-12-04 after the user merged more code  
- feature/waiter-board is now at cca6e80, ahead of origin by 4, nothing pushed.  
- The user added 9a2b059 local/no-boolean-flags, 4a842c3 local/no-unbounded-for and cca6e80 module I/O guards, all from ts-template, after c770c45. They touch .oxlintrc.json, lint/baseline.json, lint/local.js, lint/type-rules.js, lint/rules/**, lint/canary/**, scripts/canaries.ts, .dependency-cruiser.mjs and docs.  
- The lint rules changed again, so every earlier lint number is stale: the 28 regressions, the c770c45 rewrite, and the pass or fail of the full check. Nothing after 56d2117 has been verified by a green pnpm run check.  
- Step 2 above now reads: run pnpm run check --job=lint at cca6e80 first. If it passes, run the judge router tests and the real board.db lock probe, then the full check. Only then decide whether c770c45 was needed by comparing against c64dd7f code.  
- The user said they merged these commits. Whether 3ff2c2a and 61c536a were also theirs is still unconfirmed.  
- Nothing is running: no tstack run and no background job.  
