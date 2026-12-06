# Slice 4 verification: A card holds a plan

## Acceptance brief

## Slice 4: A card holds a plan, acceptance brief

**Before this slice:** a Board card was only chat. Nothing on the host could hold a plan, its revisions, its steps or what should happen next.
**After this slice:** `modules/plans` stores one open plan per card in `kitchen.db` (its own connection, `plan_schema` 1). Saves are whole revisions with a SHA-256 hash (conflict / unchanged / invalid), plans and steps move by the D53/D57 arrows, and `nextActions`, `isLegal` and `checkMoves` say what is next and who does it. Nothing calls it at runtime yet (D62). The consumers are tickets 09–11.
**Tier:** Tier 2 (unit and integration on real SQLite) plus model+dst. The slice has no UI, CLI or runtime caller, so there is nothing to drive end to end.

```gherkin
Feature: A card holds a plan

  # ✅ VERIFIED (hard_pass)
  Scenario: S1 Revisions save, conflict and refuse bad steps
    Given a card with no plan, and a temp kitchen.db
    When the owner opens a plan, saves r1, saves from base 1, saves from stale base 1, re-saves r2's content, saves bad keys / duplicates / unknown deps / cycles, opens a second plan, and the router opens one
    Then r2 is created, the stale save is a conflict that changes no row, the re-save is unchanged, every bad step is named, the second open and the router's open are refused

  # ❌ FAILED (2 probes)
  Scenario: S2 Plans and steps move only by their arrows and guards
    Given plans in every D53 status and steps in every D57 status
    When every arrow is tried with its guard passing and failing, by every actor
    Then the table tests pass (owner-only commands, fresh eyes, stale version, third verdict, third release, approved_rev = current_rev)
    But a third agent's rework of A's step is accepted (FB-1, p1), and a stale draft marks the owner's replaced answer as used (FB-4, p5)

  # ✅ VERIFIED (hard_pass)
  Scenario: S3 Step progress survives a new revision
    Given a handed-over plan with step progress
    When a revision keeps one key and drops another
    Then the kept key keeps its progress, the dropped key's row stays and leaves nextActions (INV-018 oracle on 2,000 seeds)

  # ❌ FAILED (2 probes)
  Scenario: S4 nextActions names every legal move and who takes it
    Given every one of the 7,703 states exported from the design model
    When each to-do action, and every act / stepAct command, is compared with isLegal on real SQLite
    Then they agree on every state (brain-agreement, 87/87 suite)
    But checkMoves accepts [verify, submit] by assuming a ready verdict (FB-2, p2a), and isLegal accepts an empty pr_url and a stale version that the store refuses (FB-3, p3)

  # ✅ VERIFIED (hard_pass)
  Scenario: S5 Placeholders for tickets 09 and 11
    Given cards with no plan, an open plan, and only ended plans
    When view(cardId) is read and plan_work rows are inserted
    Then view returns null / the open plan with its actions, and a second open plan_work row for the same key is refused until the first ends

  # ✅ VERIFIED sweep (hard_pass), ⏸ trace conformance BLOCKED (no_evidence)
  Scenario: S6 Seeded simulation on real SQLite with crash points
    Given two SqlitePlanStore connections on one real file per seed
    When 2,000 seeds run random saves and commands with crashes at after-begin (2,807), before-commit (2,710) and after-commit (2,799)
    Then 0 violations of INV-016..022, PRG-004 driven to closed or skipped, and seed 42 replays identically
    But the sweep never races the two connections (FB-10), a busy-like after-commit fault replays a write (FB-5), and there is no trace export to check against the model (FB-11)

  # ❌ FAILED (1 probe)
  Scenario: S7 Two connections share kitchen.db (D50)
    Given a fresh, a user_version 1 and a user_version 2 kitchen.db
    When KitchenStore and SqlitePlanStore open in either order
    Then user_version stays as KitchenStore set it and the plan tables are made once
    But opening the plan store while another connection holds a write lock fails in about 25 ms and keeps the file locked (FB-7, p8)
```

- **Evidence:** `pnpm exec vitest run modules/plans` 87/87 → `.verification-evidence/slice4-formal-2gBx/regression.retry.log`; `pnpm run check` `RESULT: PASS` → [evidence/slice-4-formal/check-summary.log](evidence/slice-4-formal/check-summary.log); DST and model logs → [evidence/slice-4-formal/](evidence/slice-4-formal/); probes → [evidence/slice-4-probes/](evidence/slice-4-probes/).
- **What this proves:** the store and pure core behave as their table tests and the model-state matrix say, on real SQLite, under crashes at three points, for one card at a time.
- **What this does not prove:** concurrent writers racing (the sim is serial), code matching the model step by step (no trace), behavior under a real router, judge or board (none exists yet), and the four failing probe rules above.

### Review
- Spec: rework accepted from any agent, `step-moves.ts:117-124` → FB-1 queued (probe p1 fails)
- Spec + State Bugs: checkMoves fabricates work results, `check-moves.ts:444-502` → FB-2 queued (p2a fails)
- Spec: isLegal substitutes payload and version, `check-moves.ts:104-108` → FB-3 queued (p3 fails)
- State Bugs: stale draft credits a replaced answer, `sqlite-plan-store.ts:364-367` → FB-4 queued (p5 fails)
- State Bugs: after-commit hook inside the retry loop, `sqlite-plan-store.ts:246` → FB-5 queued (p6 fails)
- Spec + State Bugs: no version predicate in SQL, `sqlite-plan-store.ts:538` → FB-6 queued (p9 fails)
- State Bugs: WAL before busy_timeout, handle not closed, `sqlite-plan-store.ts:185-191` → FB-7 queued (p8 fails)
- Standards: 230 baseline allowances for new files, `lint/baseline.json` → FB-8 queued
- Standards: no CONTEXT.md entries, `docs/MODULES.md:59` → FB-9 queued
- Spec: DST fault matrix lacks contention, `plans-runner.ts:433-629` → FB-10 queued
- Indicate: no trace export → FB-11 queued
- Spec + State Bugs: router to-do gate vs R8, `check-moves.ts:249-251,553-585` → D-1 resolved as D71 (user: "d1 a"): keep the gate, R8 amended; p2b retired
- Indicate: model dead branches and mutant coverage gaps → D-2, fixed in indicate (user: "D2 fix this"); logs `evidence/slice-4-formal/d2-*.log`
- State Bugs: approve / validation carry no revision → D-3 accepted as D70 (user: "D3 yes fix this too") → FB-12 open, probe p10 fails
- Standards: ProcessCrash masked by rollback in `tryTx`, `sqlite-plan-store.ts:237-252` → ruled out by p7 (the same error object escapes at after-begin and before-commit; nothing written)
- Standards: 800-line rule on `sim/runner/plans-runner.ts` (866 lines) → ruled out (`docs/MODULES.md:31` scopes it to `modules/`)
- Standards (smell, your call): `rejectedCurrent` / `forcedCurrent` duplicated in `next-actions.ts:7-20` and `plan-moves.ts:47-60`, so the list and the guard could drift

### Worth fixing: your pick

| FB | Finding | Origin | Harm | Jev | Your call |
|---|---|---|---|---|---|
| FB-6 | Step UPDATE lacks SQL version check | slice | none today; second guard | fix-now 0.94 | ? |
| FB-7 | Store open fails fast on busy kitchen.db, file stays locked | slice | board start fails while kitchen writes | fix-now 0.92 | ? |
| FB-9 | CONTEXT.md lacks plan words | slice | docs | fix-now 0.85 | ? |
| FB-1 | Any agent can take over rework | slice | wrong agent shown, step stuck | fix-now 0.82 | ? |
| FB-2 | checkMoves credits verify with a verdict | slice | router plans a submit the store refuses | fix-now 0.79, low confidence | **needs your pick** |
| FB-5 | After-commit fault replays a write | slice | sim tests a different program | fix-now 0.79, low confidence | **needs your pick** |
| FB-11 | No trace export | slice | no code-vs-model check | fix-now 0.76, low confidence | **needs your pick** |
| FB-4 | Stale draft credits replaced answer | slice | owner's correction lost | fix-now 0.74, low confidence | **needs your pick** |
| FB-3 | isLegal ignores payload and version | slice | callers trust a wrong yes | fix-now 0.73, low confidence | **needs your pick** |
| FB-8 | Lint baseline raised for new code | slice | ratchet off for the module | fix-now 0.68, low confidence | **needs your pick** |
| FB-10 | DST never races the connections | slice | race proof rests on design only | fix-now 0.67, low confidence | **needs your pick** |

### Not covered by this slice
- Router, work rows, `tk` CLI → [09 Plans move by themselves](wayfinder/09-plans-move-by-themselves.md)
- Judge plan moves inside `decide`, planner and verifier → [10 Agents plan a card](wayfinder/10-agents-plan-a-card.md)
- Plan, question and approval screens → [11 The board runs a plan](wayfinder/11-the-board-runs-a-plan.md)
- Work DAG panel → [06](wayfinder/06-card-shows-its-work-dag.md), [07](wayfinder/07-who-writes-the-work-dag.md)

### Try it yourself
- `pnpm exec vitest run modules/plans` (about 60 s)
- `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts`
- `node .scratch/waiter-board/evidence/slice-4-probes/p1.ts` (each probe exits 1 while its finding stands)

## Target checkout

- Repo `F:/MyWork/tkitchen`, branch `feature/waiter-board`, HEAD `4ba334b368a95682bc07d0c2893d3eb182361f66`. Working tree: only `.scratch/` record files changed or added. No product code is uncommitted.
- Slice Base `f8e0eff` (parent of the first plans commit). Slice commits: issue 22 `9cd75e3 56ef1b5 78e6b63 c7da777 a663f68 0c10537`; issue 23 `589cc83 7c742e3 3532216`; issue 24 `33ebdbc 2a8754b 368599e 2c08914`. No later commit touches `modules/plans` or the plans sim files (`git diff --stat 2c08914 HEAD` on them is empty). The range also holds the slice 3 merge (`89a2508`) and Hegel sim work (`8c53f4a`, `6c7adcf`, `4ba334b`); those are out of scope here.
- Environment: Windows 11, Node v26.3.0, pnpm. Formal CLI `F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js`.

## Requirements, recipes and results

| Req | Recipe | Expected | Actual | Verdict |
|---|---|---|---|---|
| R1, R2, R3, R10, R13 | `pnpm exec vitest run modules/plans` (revisions, sqlite-plan-store) | pass | 87/87 (first run 85/87: two EPERM at temp cleanup `sqlite-plan-store.test.ts:200` under concurrent load; exact rerun alone 87/87) | PASS (hard_pass) |
| R4, R12 | same suite + DST INV-018 oracle | pass | pass, 0 violations | PASS |
| R5, R6, R7, R14, R15, R16 | same suite + probes p1, p5, p9 | pass | suite passes; p1 FAIL, p5 FAIL, p9 FAIL | FAILED (FB-1, FB-4; FB-6 hardening) |
| R8, R11 | brain-agreement over 7,703 model states + probes p2a, p2b, p3 | agree | brain-agreement passes; p2a FAIL, p3 FAIL; p2b retired by D71 | FAILED (FB-2, FB-3) |
| R9 | sqlite-plan-store view / plan_work cases | pass | pass | PASS |
| R17 (PRG-004), INV-016..022 | `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts` | 0 violations, every crash point hit | 0 violations, 231 s; after-begin 2,807, before-commit 2,710, after-commit 2,799; no temp left by the sim | PASS (hard_pass) |
| Replay | `DST_SEED=42 …` twice | identical | identical summaries | PASS |
| Trace conformance | `DST_TRACE_OUT` | traces conform | not supported by plans sim | BLOCKED (no_evidence) → FB-11 |
| Model `plans.mjs` | `node "$cli" plans.mjs [--mutants plans-mutants.mjs]` | all pass, mutants cover every property | 7,722 states, all properties pass; mutants 6/6 killed but coverage omits INV-018, INV-021 | PASS after D-2 fix (6/6, full coverage) |
| Model `plans-run.mjs` | same with `plans-run-mutants.mjs` | all pass | 42,977 states, 7 invariants + PRG-004 pass; FAIL on dead branches `router.review.s0.A`, `router.review.s1.A`; mutant coverage omits INV-016, INV-019, INV-022 | PASS after D-2 fix: 42,977 states, no dead branch, 7/7 mutants, full coverage |
| Combined `waiter-board.mjs` | same with `waiter-board-mutants.mjs` | all pass | 60,546 states; FAIL on the same dead branches; 20/20 mutants, coverage omits INV-016..022, PRG-004 | PASS after D-2 fix: 60,546 states, 33/33 mutants, full coverage |
| D50 open under contention | probe p8 | waits ≥ 4.5 s, then closes handle | `database is locked` in 23–28 ms, `rmSync` EPERM | FAILED → FB-7 |
| Post-commit retry | probe p6 | 1 row | 2 rows | FAILED → FB-5 |
| Crash escape | probe p7 | same error object, nothing written | as expected | PASS |
| Late approval | probe p4 | INFO | late approve recorded r2; no revision field | decision D-3 |
| Repo gate | `pnpm run check` (alone, quiet machine) | `RESULT: PASS` | `RESULT: PASS`, exit 0 | PASS |

Jev: not run on outcomes. Every verdict above is deterministic (harness assertions, probe exits, CLI verdicts). Jev advised only on worth-fixing ([jev-triage-1.md](evidence/slice-4-probes/jev-triage-1.md)).

## Failing at Base

None of the plans checks exist at Base. The EPERM on temp cleanup is a known false failure on this Windows host under concurrent load (slice 3 journal). It passed alone.

## Drift

- Adjustment (record): issues 22–24 still say `status: open` and the map says "implementation pending", though all three are built and their QA rounds passed (issue 24 round 3 `verdict: pass` at `2c08914`). To be closed when the slice closes.
- Missing: FB-6 (SQL version check the plan's Tests asked for), FB-10 (the plan's DST fault matrix), FB-11 (trace conformance for a model+dst slice).
- Contradicted, resolved: D-1 (R8 wording vs repair `368599e` and model INV-017) → D71 keeps the code and amends R8.

## Status

ACCEPTED by the user 2026-12-07 ("accept this slice") at `c30925e` (re-verify 1; fixes `938e391 3ab7316 c30925e` on `tstack-1119f8ae`, not merged): FB-1..FB-12 verified. D-1 → D71, D-2 fixed in indicate, D-3 → D70 → FB-12.

## Re-verify 1 (2026-12-07)

- Probes p1, p2a, p3, p5–p10: exit 0. Retired p2b still fails (D71 gate held); p4 retired (superseded by p10).
- Probe setup change (indicate): `fixture.ts` seed passes `rev: 1` to approve and hand_over, as D70 requires of every caller. The fix session was not allowed to edit probes, and the user chose to keep a missing `rev` refused in code, so the setup was updated here; p1/p3 assertions unchanged. With the old setup p1/p3 exit 1 at setup.
- FB-8 baseline count 0; FB-9 terms 7/7; FB-11 traces conform for seeds 1, 7, 11, 42, 1234 (draft and run parts).
- `modules/plans` 126/126; DST 300 seeds 0 violations, crash points after-begin 368 / before-commit 343 / after-commit 405, races busy 179 / same-version 49 / stale-save 154; `pnpm run check` RESULT: PASS.
- Logs: `evidence/slice-4-reverify-1/`.
