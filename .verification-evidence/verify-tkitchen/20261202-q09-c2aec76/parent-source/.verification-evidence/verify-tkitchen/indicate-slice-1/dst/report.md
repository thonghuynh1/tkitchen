# Waiter board Slice 1 — formal and DST hand-off

**Overall: hard_fail for acceptance evidence.** The bounded model and 2,000-seed simulation pass, but production-only revocation mutations escape the DST, and its requested 50-seed baseline fails a coverage assertion. These are harness findings, not observed violations in unmodified production code.

- Revision `feature/waiter-board` HEAD `f0d0db51077cddbfba4db1371f169abc446e97b1`; requested base `3bc6f97e`.
- Evidence: `.verification-evidence/verify-tkitchen/indicate-slice-1/dst/`; each run's full output and exit code are in its `.log`.
- **Broad sweep — hard_pass:** seeds 1–2000, 23,906 model steps, 0 violations, exit 0. No fallback needed.
- **Coverage counts (2,000 seeds):** SSE drop/catch-up 98; duplicate/concurrent redeem 545; remove/post 860; close/stale redeem 3,088; archive/multiple streams 187; restart/catch-up 18; restart/revoked invite 524. These are harness counters, not proof of actual concurrent execution or real process restarts.
- **Full `npm run test:sim` — hard_pass:** exit 0; 7/7 files, 23/23 tests passed. Board: 200 seeds, 2,349 steps, 0 violations; round: 200 seeds, 0 violations. `full-sim-verbose.log` lists every individual passing test.
- **Determinism — hard_pass for state/trace:** seed 42 both runs pass; raw output differs in start time/duration only (raw `diff` exit 1); normalized output and independently generated JSONL traces match byte-for-byte; built-in trace-hash/state replay test passes.
- **Trace conformance — hard_pass:** seed 1: 3 records; 7: 24; 42: 7; 1234: 7; 99999: 5. All 5 sim runs and all 5 checker invocations exit 0, with 0 illegal transitions and 0 invariant violations. Checker counts include initial state.
- **Model — hard_pass within model bounds:** exit 0, 370 states, 1,610 transitions, max depth 14; INV-001..004 and PRG-001 pass. `--mutants`: 5/5 killed, including progress mutant, exit 0. PRG is reachability (catch-up or removal/archive), not an unbounded fairness guarantee.
- **Bounds:** simulation is one card, Alice/Charlie, at most 2 messages and 2 invite versions; 26 scheduled rounds plus final catch-up. Formal and sampled traces are bounded evidence, not a universal proof of the deployed application.

## Anti-vacuity, isolated detached worktree

Requested `DST_SEEDS=50` **baseline itself fails** (exit 1, 0 violations): `serverRestartCatchUp=0` violates its coverage assertion. Consequently an exit 1 alone is not a kill; only a named invariant violation counts. Every mutation below was reset separately; exact patches and full logs are preserved.

| Break | Caught by 50 seeds? | First named invariant / seed |
|---|---|---|
| Remove `CardService.createCard` owner check | Yes | INV-001 / 2 |
| Make live hub `revokeCardAccess` a no-op | Yes | INV-001 / 2 (also INV-004) |
| Remove invite revoke on removal in SQLite **and matching sim double** | Yes | INV-002 / 3 |
| Skip only catch-up membership check, retain not-found guard | Yes | INV-003 / 3 |
| Archive retains non-owner members in SQLite **and matching sim double** | Yes | INV-004 / 2 |
| Return no catch-up entries (extra progress mutant) | Yes | PRG-001 / 2 |
| Remove HTTP remove-member route's `revokeCardAccess` call | **No** | 0 violations; no seed |
| Remove only SQLite removal invite-revocation UPDATE | **No** | 0 violations; no seed |
| Remove only SQLite archive member DELETE | **No** | 0 violations; no seed |

- The last three production-only mutations have 50-seed exit 1 **only** for the baseline coverage failure; with 200 seeds each passes both tests, exit 0, 0 violations. Exact escaped patches: `inv001-route.patch`, `inv002-sqlite.patch`, `inv004-sqlite.patch`. The paired mutations demonstrate double-oracle sensitivity, **not** coverage of SQLite itself.
- Counterexample replay: apply the relevant saved patch in a fresh isolated worktree, then `DST_SEED=3 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts` for INV-002 or scoped INV-003; use `DST_SEED=2` for INV-001, INV-004, or PRG-001. These are injected-fault counterexamples, not clean-code failures.
- Diagnosis: `sim/runner/board-runner.ts` uses `SimCardStore`, directly calls services/hub and manually checks membership/revokes streams; it does not execute SQLite or HTTP route orchestration. Restart replaces the in-memory hub while retaining stores; the concurrent-redeem counter does not establish real concurrent SQLite transactions. `/v1/stream` is user-wide, whereas the model assumes card-specific stream membership.
- Next: add end-to-end/real-adapter DST or equivalent deterministic tests for HTTP revoke wiring, SQLite transactions/restart and actual interleavings; make the 50-seed fault schedule cover restart/catch-up without weakening the coverage requirement. Re-run anti-vacuity and all checks before acceptance.
- Cleanup: temporary junction removed with `cmd /c rmdir`; detached worktree removed; original `node_modules` verified present. No tracked file in the main worktree was modified by these checks. Concurrent agent's other untracked files were left untouched.
