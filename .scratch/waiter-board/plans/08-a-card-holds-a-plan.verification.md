# Verification: A card holds a plan (draft check)

Verifier: fresh explore session, read-only, 2026-12-04. The `skill:verify-plan` catalog tool was not reachable from the verifier session, so it used the fallback rule (pass / concern / fail, each a `fact-fix` or a `decision`). It did not run an SQLite probe, the test suite or the model.

Verdict: NEEDS GRILL. Resolve the open choices and fix legality and proof before the cut.

## Findings

- F-001: concern, fact-fix (WAL startup). `store.ts:49-61,72-95`: the version-0 path uses bare `CREATE TABLE`, but only for its own table names, so opening plans first is safe. Initialise `plan_schema` in a transaction and bound the contention.
  - Fixed: D50, plus the `plan-revisions` store task (IF NOT EXISTS inside one `BEGIN IMMEDIATE`, 200-attempt bound, test matrix at `user_version` 0/1/2, a second open).
- F-002: concern, fact-fix (grounding and conventions). There is no precedent in the repo for a version kept per module; the summary of avoided words was incomplete; and `docs/MODULES.md` needs a note that this module is not wired in `run.ts` yet.
  - Fixed: D50, Global constraints, the `plan-revisions` task.
- F-003: fail, decision. Who opens a plan; Q1–Q5 are still open while D50–D53 and D58 are marked settled; D51 promised that `KitchenStore`'s private connection could be shared.
  - Fixed in text: R1, Q2 (who opens), D61, Q1 (the sharing promise removed).
  - Still open: Q1–Q5 go to the grill.
- F-004: fail, decision (lifecycle fidelity). Points to settle: Skipped, the Ready-required submit, input answers, a newer draft next to a handed-over revision, substeps, comment verdicts, the verdict reset, and who answers versus the assumption semantics.
  - Fixed: Q12 (assumed, listed), D53, D57 (`comment_review`, verdict reset), D58, D61.
- F-005: fail, decision (one legality contract). The to-do list and the legal commands were mixed up; the router move types were not named; batch semantics were missing; it was unclear how `merge` and `merged` relate; `reply`/`escalate`/`pr_reply` were not placed.
  - Fixed: R8, R11, the one predicate `isLegal`, the router `PlanMove` kinds, Q13 (each move checked in sequence), D60.
- F-006: fail, fact-fix (the proof could not run). The model files were missing; the close/reopen test sat in the wrong step; R9 and the SQL version and fresh-eyes tests had no tasks; the crash injection was not specified; PRG-004 was only checked at quiescence.
  - Fixed: the Tests section (the model belongs to the grill and the cutting gate, and is exported as a state fixture), the close/reopen test moved to `plan-lifecycle`, explicit tasks added for R9, R14 and R15, `PlanStoreFaults` with three crash points, close-and-reopen to free the lock, crash-point coverage, PRG-004 driven to `closed`, and seed parsing like `judge-runner.ts`.

## Passed

- The grounding: `KitchenStore`, the v2 upgrade, `inTx`, 639 lines, the slice 3 judge tables, `JudgeStore`, `validateMoves`, `waiterReplyId`.
- Coverage of every ticket question and of both placeholders. R1–R17 each have a step that delivers them.
- The commands and paths: `package.json` scripts, both vitest configs, `sim/faults/crash.ts` → `CrashInjector`, `sim/runner/judge-runner.ts`.
