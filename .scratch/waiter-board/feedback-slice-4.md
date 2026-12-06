# Slice 4 feedback

Report: [Slice 4 verification](verification-slice-4.md) · Map: [map](map.md) · Probes: [evidence/slice-4-probes](evidence/slice-4-probes/) (run each with `node .scratch/waiter-board/evidence/slice-4-probes/<probe>.ts` from the repo root; exit 0 = the rule holds) · Jev: [jev-triage-1.md](evidence/slice-4-probes/jev-triage-1.md)

> Fix sessions change product code and tests only. Set `Status:` to exactly `fixed` or `ticketed`; never write **Verified**. A fix that needs a change to a formal model, its property or coverage hashes, a test's asserted behavior, a probe, an acceptance criterion, the contract, or the ledger goes back to indicate as a decision item instead of being made.

Shared **Must not break** for every item: `pnpm exec vitest run modules/plans` (87/87 at `4ba334b`, about 60 s; brain-agreement covers all 7,703 model states), `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts` (0 violations, every crash point hit), and `pnpm run check` → `RESULT: PASS`. Run gates one at a time on this Windows host. An EPERM on temp cleanup under load is a known false failure; rerun the command alone.

## FB-1: Any agent can take over a step's rework
- Status: verified
- Captain decision (round 3): fixture.ts seed() calls approve and hand_over without rev, a probe-side contract violation; D70 stands and the runtime does not tolerate a missing rev. Behavior passes with a fixture copy that passes rev: 1; the named probe fails until the fixture is corrected separately. Not marked fixed.
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: once agents run steps, a reviewer or a third agent can say it is reworking a step that is still held by its implementer, so the board shows the wrong agent at work and nothing it does can be submitted.
- Finding: Spec + State Bugs. `modules/plans/lib/step-moves.ts:117-124` accepts `rework` from any agent and changes only status and version, keeping the old `session`. The model sends rework "back to its implementer" (`.scratch/waiter-board/model/plans.mjs:307-310`).
- Expected: `rework` on a `changes_requested` step succeeds only for the agent session that holds the step (its implementer), after a reviewer's `request_changes` and after the router's `feedback` alike. Any other agent, the judge or the router is refused, and the version does not change.
- Re-verify probes: `p1.ts` (A implements, B requests changes, C sends `rework` → refused, version stays 4). It must exit 0.
- Must not break: shared list; `modules/plans/tests/step-moves.test.ts` D57 arrows.
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p1.ts`: exits 1 at `4ba334b` (C's rework succeeded, version 4→5) and must exit 0 after the fix.
- Scenario: S2
- Worth fixing: Jev fix-now 0.82 (fix 0.88 / ticket 0.12 / residual 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: Probe p1 needs a fixture that approves with `rev` (see FB-12 note).
- Fix: rework is a holder move in `step-moves.ts` (`isHolder`), so `isLegal` and the store agree. Proof: p1 at 4ba334b: exit 1 (C's rework done, version 4->5). After: exit 0, C refused, version stays 4. New unit test in `step-moves.test.ts`. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p1 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/). Probe setup updated in indicate for D70: `fixture.ts` seed passes `rev: 1` to approve and hand_over (the revision it saw); assertions unchanged. With the pre-D70 fixture p1/p3 stop at setup, as the fix session reported; code keeps refusing a missing rev (user, 2026-12-07).

## FB-2: checkMoves treats a verify request as if a ready verdict came back
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: the router's plan check would approve "verify, then submit" in one go, as though the verifier had already said "ready", so the router could plan a submit that the store then refuses once the real verdict is "not ready".
- Finding: Spec (scope creep) + State Bugs. `modules/plans/lib/check-moves.ts:444-502` fabricates results of work requests (a synthetic `ready` validation at `:454-460` under `JUDGE_SESSION`, finished revisions, step moves). `modules/plans/tests/check-moves.test.ts:182-184` asserts `[verify, submit]` is accepted.
- Expected: when `checkMoves` checks a list in turn (Q13), a work-request move (`plan`, `revise`, `rework`, `instruct`, `verify`, `implement`, `review`) changes the simulated state only by what the store records when it is requested, never by what the work will produce (D60: "only checked here"). A later move that needs that work's outcome is refused.
- Re-verify probes: `p2a.ts` (draft r1, no validation: `checkMoves([verify, submit], "router")` is refused). It must exit 0. Siblings this rule covers and the fixer must keep consistent: `[implement, review]` and `[review, merged]` on one step must not pass on an assumed outcome either.
- Must not break: shared list. Keep the router to-do gate (D71): `checkMoves([submit], "router")` on an unvalidated draft stays refused.
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p2a.ts`: exits 1 at `4ba334b` (batch accepted) and must exit 0 after the fix.
- Scenario: S4
- Worth fixing: Jev fix-now 0.79, low confidence (0.86 / 0.14 / 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: The old test asserting `[verify, submit]` accepted now asserts refused, as the item names.
- Fix: `check-moves.ts` now simulates only direct acts (submit, close, merged, question, answer, replan); plan, revise, verify, implement, review, rework, instruct leave the state unchanged. D71 router gate kept. Proof: p2a at 4ba334b: exit 1 (batch accepted). After: exit 0. `[verify, submit]`, `[implement, review]`, `[review, merged]` are all refused; test in `check-moves-router.test.ts`. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p2a exit 0; D71 gate held (retired p2b still refused); gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-3: isLegal ignores what is in the command
- Status: verified
- Captain decision (round 3): fixture.ts seed() calls approve and hand_over without rev, a probe-side contract violation; D70 stands and the runtime does not tolerate a missing rev. Behavior passes with a fixture copy that passes rev: 1; the named probe fails until the fixture is corrected separately. Not marked fixed.
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: the router and judge ask `isLegal` whether a command will go through, and it says yes to a review submission with no PR link, or to a step update based on an old version, which the store then refuses.
- Finding: Spec. `modules/plans/lib/check-moves.ts:104-108,255-256,315-322` substitutes a valid payload and the current version before deciding. `brain-agreement.test.ts:325-355,375-435` never tries negative payloads.
- Expected: `isLegal(plan, command, actor)` decides the command as submitted: its payload (for example an empty or missing `pr_url`, or a question with no text or options) and its `expectedVersion` for step commands. It agrees with `act`/`stepAct` on every input. A stale version gives a not-ok reason that names the version.
- Re-verify probes: `p3.ts` (in_progress step held by A: empty `pr_url` and stale `expectedVersion` 0 → `isLegal` not ok, as the store says). It must exit 0.
- Must not break: shared list (brain-agreement must stay green on all 7,703 states).
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p3.ts`: exits 1 at `4ba334b` (`isLegal` accepted both) and must exit 0 after the fix.
- Scenario: S4
- Worth fixing: Jev fix-now 0.73, low confidence (0.82 / 0.18 / 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: Probe p3 needs the FB-12 fixture note.
- Fix: `PlanCommand` carries the payload: `prUrl`, `expectedVersion` on step commands, `text`/`options` on `question`, `reason` on `skip`, `rev` on approve/reject/hand_over/verify. `isLegal` trials the command as submitted; a stale version reason names both versions. Proof: p3 at 4ba334b: exit 1 ([true,true]). After: exit 0 ([false,false]). brain-agreement now also tries an empty pr_url, empty options, blank text and wrong revisions on all 7,703 states; the sim oracle compares the store with `isLegal` on the real command including stale versions. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p3 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/). Probe setup updated in indicate for D70: `fixture.ts` seed passes `rev: 1` to approve and hand_over (the revision it saw); assertions unchanged. With the pre-D70 fixture p1/p3 stop at setup, as the fix session reported; code keeps refusing a missing rev (user, 2026-12-07).

## FB-4: A stale draft marks the owner's newer answer as used
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: if the owner corrects an assumed answer while a planner is still writing, the planner's draft (written for the old answer) is recorded as using the new one, and the board stops asking for a revision. The owner's correction never reaches the plan.
- Finding: State Bugs. `modules/plans/lib/questions.ts:85-94` clears `incorporated_in` on replace without changing the revision. `sqlite-plan-store.ts:364-367` and `questions.ts:109` credit by question number alone.
- Expected: a save credits a question only for the answer it was written against. If the answer changed since the save's base revision (replaced or newly answered after it), that question is not marked incorporated (or the save is refused naming it), and `nextActions` keeps `revise` (judge).
- Re-verify probes: `p5.ts` (assumption A → owner replaces with B → save from current base with `incorporates:[1]` → question 1 not incorporated for B, and `nextActions` contains `revise`). It must exit 0.
- Must not break: shared list; `questions.test.ts` (incorporation by save, replace clears `incorporated_in`).
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p5.ts`: exits 1 at `4ba334b` (`incorporated_in = 2`, actions `[verify]`) and must exit 0 after the fix.
- Scenario: S2
- Worth fixing: Jev fix-now 0.74, low confidence (0.83 / 0.17 / 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: Repair round 1 (QA, 938e391): the first version credited by revision number only, so a first answer arriving after the base revision was still credited to a stale draft. Now `PlanSaveInput` has an optional `answersRead` (the answers the planner read, from `readAnswers(view.questions)`); a question named in `incorporates` is credited when its entry in `answersRead` equals the stored answer, or, with no entry, when the answer was recorded at a revision before `baseRev` (`plan_question.answered_rev`, added in place). This adds one optional field to the save contract: indicate to confirm. Callers that name `incorporates` after an answer arrived at the base revision must send `answersRead`.
- Fix: `isCreditable` in `questions.ts`, `answered_rev` in `plan-store-*.ts`. Proof at 3ab7316: p5 exit 0; QA reproducer `fb4-first-answer.ts` (first answer after base, stale save) now not credited and `revise` listed (was credited 2, `verify`); store tests: new/replaced answer credited only with proof (`sqlite-plan-store-views.test.ts`). `modules/plans` 125/125; DST_SEEDS=300 violations=0; traces 1/7/11/42/1234 conform.
- Verified: 2026-12-07 re-verify 1 — PASS: p5 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-5: A fault after COMMIT makes the store write twice
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: none for users today. In the simulation, a "busy" fault injected just after a commit makes the store run the same command again (two copies of one question), so the sim's after-commit crash point tests a different program from the real one.
- Finding: State Bugs. `sqlite-plan-store.ts:224-252`: the `after-commit` hook (`:246`) runs inside the busy-retry loop, after `COMMIT` (`:245`).
- Expected: nothing that runs after a successful `COMMIT` can make the store retry the command. An error from the after-commit point escapes to the caller as is, and the committed write is there exactly once.
- Re-verify probes: `p6.ts` (after-commit throws `errcode: 5` once on an `act` that adds a question → exactly 1 question row after reopening). It must exit 0. `p7.ts` (a crash at after-begin or before-commit escapes as the same object and writes nothing) must still exit 0.
- Must not break: shared list.
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p6.ts`: exits 1 at `4ba334b` (2 rows) and must exit 0 after the fix.
- Scenario: S6
- Worth fixing: Jev fix-now 0.79, low confidence (0.86 / 0.12 / 0.02); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: none
- Fix: `inTxWith` retries only up to and including COMMIT; `after-commit` runs once after the retry loop and escapes as is. Proof: p6 at 4ba334b: exit 1 (2 rows). After: exit 0 (1 row); p7 still exit 0. Unit test in `sqlite-plan-store.test.ts`. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p6 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-6: Step updates do not check the version in SQL
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: none today. The version check works only because every step write runs inside one locked transaction, and the plan asked for the check in the SQL itself as a second guard.
- Finding: Spec + State Bugs. `sqlite-plan-store.ts:538`: `UPDATE plan_step_run SET … version = ? WHERE plan_id = ? AND key = ?`.
- Expected: every `UPDATE plan_step_run` binds the caller's expected version in its `WHERE` clause, and the store checks that exactly one row changed (zero → `stale`, with nothing written).
- Re-verify probes: `p9.ts` (static: every `UPDATE plan_step_run` statement contains a `version = ?` predicate in `WHERE`). It must exit 0.
- Must not break: shared list; R15 store test in `sqlite-plan-store.test.ts`.
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p9.ts`: exits 1 at `4ba334b` and must exit 0 after the fix.
- Scenario: S2
- Worth fixing: Jev fix-now 0.94 (0.96 / 0.04 / 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: none
- Fix: Every `UPDATE plan_step_run` binds `AND version = ?` and the store checks one row changed (else `stale` with the current version). Proof: p9 at 4ba334b: exit 1 (0/1). After: exit 0 (1/1). Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p9 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-7: Opening the plan store on a busy kitchen.db fails at once and keeps the file locked
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: code-review
- User impact: once the board opens plans, starting it while the kitchen is writing fails within a few milliseconds with "database is locked", and on Windows the file stays held until the process exits.
- Finding: State Bugs. `sqlite-plan-store.ts:185-191` sets WAL before `busy_timeout` and outside the retry, and does not close the handle when start-up fails.
- Expected (D50, verification F-001): opening `SqlitePlanStore` while another connection holds a write lock waits within the busy bound (busy_timeout 5000 plus the bounded retry) and succeeds once the lock is released. If start-up still fails, it closes its handle before throwing.
- Re-verify probes: `p8.ts` (another connection holds `BEGIN EXCLUSIVE` on a fresh file and never releases it → the constructor waits at least 4.5 s, throws `SQLITE_BUSY` (errcode 5), and the temp directory can then be removed). It must exit 0.
- Must not break: shared list; the D50 open-order tests in `sqlite-plan-store.test.ts` (fresh, `user_version` 1 and 2 files, both orders).
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p8.ts`: exits 1 at `4ba334b` ("database is locked" after 23–28 ms, `rmSync` EPERM) and must exit 0 after the fix.
- Scenario: S7
- Worth fixing: Jev fix-now 0.92 (0.95 / 0.05 / 0); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: none
- Fix: The constructor sets `busy_timeout` first, then WAL, and closes its handle if start-up throws. Proof: p8 at 4ba334b: exit 1 (19 ms, rmSync EPERM). After: exit 0 (about 7.4 s, SQLITE_BUSY, folder removable). Tests: waits for a lock held by a child process and then opens; a corrupt file start-up releases its handle. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p8 exit 0; p7 exit 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-8: The lint baseline was raised to let the new module in
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: none at run time. The lint ratchet no longer guards `modules/plans`: 230 allowances for brand-new files were added to `lint/baseline.json`, so new code here can carry the same violations unnoticed.
- Finding: Standards (hard). `lint/baseline.json:1955-1974,3204-3413`; AGENTS.md "do not raise allowances to make a check pass"; ADR 0006.
- Expected: no `lint/baseline.json` entry for any file created in this slice (`modules/plans/**`, `sim/plans.sim.ts`, `sim/runner/plans-*.ts`), and `pnpm lint` passes. Violations are fixed in code, or opted out only through `docs/lint-opt-outs.md` / `lint/allowed-directives.json` with a reason.
- Re-verify probes: `node -e "const b=require('./lint/baseline.json');const k=Object.keys(b).filter(k=>/^(modules\/plans\/|sim\/plans\.sim\.ts|sim\/runner\/plans-)/.test(k));console.log(k.length);process.exit(k.length?1:0)"` → prints 0, exit 0; `pnpm run check --job=lint` passes.
- Must not break: shared list.
- Proof: the `node -e` probe above prints 230 and exits 1 at `4ba334b`. It must print 0 and exit 0 after the fix.
- Scenario: new
- Worth fixing: Jev fix-now 0.68, low confidence (0.79 / 0.20 / 0.01); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: Indicate should confirm the two opt-outs are acceptable under ADR 0006; the alternative is a hand-written SHA-256 and a non-sync folder creation.
- Fix: All plans files pass the linter. 230 baseline entries removed (`lint/baseline.json` only loses plans entries). Files were split along seams. Two scoped opt-outs in `.oxlintrc.json` with reasons in `docs/lint-opt-outs.md`: `import/no-nodejs-modules` + `node/no-sync` for `modules/plans/lib/adapters/*.ts` (node:sqlite edge), `import/no-nodejs-modules` for `modules/plans/lib/revisions.ts` (sha-256 of a revision). Proof: The `node -e` probe prints 0, exit 0 (was 230); `pnpm run check --job=lint` PASS. Test count rose (124 vs 87 files-split) with no assertion dropped. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: baseline count 0, exit 0; plans opt-outs in docs/lint-opt-outs.md with reasons (node:sqlite edge, node:crypto hash, same as judge/triggers/waiter); gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-9: CONTEXT.md has no entries for the plan words
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: none at run time. People and agents reading the glossary find no definition of Plan, Revision, Step run, Plan question, Validation or Plan decision, though code and tickets 09–11 use them.
- Finding: Standards (hard). `docs/MODULES.md:59` requires a glossary entry for each new concept a module names. `modules/plans/lib/contract.ts:16-39,85-134`.
- Expected: `CONTEXT.md` defines each domain concept `modules/plans` exports in its contract (Plan, Plan revision, Plan step, Step run, Plan question, Plan validation, Plan decision, Next action, Plan move), using the same names as the contract and no _Avoid_ words.
- Re-verify probes: `for w in "Plan revision" "Step run" "Plan question" "Plan validation" "Plan decision" "Next action" "Plan move"; do grep -q "\*\*$w\*\*" CONTEXT.md || { echo "missing $w"; exit 1; }; done` → exit 0; `pnpm run check --job=lint` passes (context-terms rule).
- Must not break: shared list.
- Proof: the grep loop exits 1 at `4ba334b` and must exit 0 after the fix.
- Scenario: new
- Worth fixing: Jev fix-now 0.85 (0.90 / 0.09 / 0.01); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: none
- Fix: `CONTEXT.md` defines Plan, Plan revision, Plan step, Step run, Plan question, Plan validation, Plan decision, Next action and Plan move, each with an _Avoid_ phrase that no identifier uses. Proof: The grep loop exits 0 (was 1); lint PASS (context-terms). Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: grep loop exit 0, all 7 terms; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-10: The plans simulation never makes the two connections race
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: code-review
- User impact: none directly. The 2,000-seed sweep passes, but it runs commands one after another, so "two agents save or claim at once" is proven by the transaction design, not by a schedule that tries it.
- Finding: Spec. `sim/runner/plans-runner.ts:433-443,465-476,558-591,624-629`. The plan's DST fault matrix asks for "stale save racing a fresh save; two `stepAct` with the same version; … `SQLITE_BUSY` from the other connection".
- Expected: the sweep reads its stale inputs from a real earlier snapshot (taken before a competing write commits on the other connection) for both saves and step commands, and runs schedules where one connection holds the write lock while the other's command waits and then retries. Each of these has a coverage counter that must be above 0 across the sweep, and the oracles INV-016 and INV-021 hold (exactly one of two racing writes commits).
- Re-verify probes: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts`: passes and asserts coverage counters above 0 for `staleSnapshotSave`, `sameVersionStepRace` and `busyFromOtherConnection` (the fixer may name them differently but must assert all three), with 0 violations.
- Must not break: shared list; crash-point coverage at all three points.
- Proof: at `4ba334b` no such counter exists (`grep -n "busy\|race" sim/runner/plans-runner.ts` shows no contention schedule). After the fix, the sweep asserts all three counters.
- Scenario: S6
- Worth fixing: Jev fix-now 0.67, low confidence (0.78 / 0.21 / 0.01); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: Not mutation-tested against a weakened store; the SQL version guard (FB-6) would also mask an app-level stale check being removed.
- Fix: The sim has ops `raceSave`, `raceStep`, `busyWrite` (and races inside the drive). `busyWrite` uses a worker thread that holds a real write lock on the file while the store's own retry loop waits (`SimStore` sets busy_timeout 0). Proof: Counters asserted above 0 for 30+ seeds: `staleSnapshotSave`, `sameVersionStepRace`, `busyFromOtherConnection`; at 300 seeds 154/49/179, violations=0, crash points all hit. Oracles: second racing write must be conflict/stale with rows unchanged (INV-016, INV-021). Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: sweep asserts staleSnapshotSave, sameVersionStepRace, busyFromOtherConnection > 0; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-11: The plans simulation cannot be checked against the design model
- Status: verified
- Reopens: 0
- Severity: hardening
- Source: indicate
- User impact: none directly. Nothing checks that the real code moves through the same states as `plans.mjs`, which earlier slices checked with trace conformance.
- Finding: `grep DST_TRACE_OUT sim/plans.sim.ts sim/runner/plans-runner.ts` finds nothing (formal log `evidence/slice-4-formal/`), so trace conformance is no_evidence.
- Expected: with `DST_TRACE_OUT=<file>`, the plans sim writes a JSONL trace of its actions read from real SQLite snapshots, in the format the formal CLI checks, and `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/plans.mjs --trace <file>` exits 0 for seeds 1, 7, 11, 42, 1234 (and `plans-run.mjs` for the run part).
- Re-verify probes: the five seed commands above, each exit 0 with matched steps above 0.
- Must not break: shared list. The fix must not edit `plans.mjs` or `plans-run.mjs`; a needed model change goes back to indicate.
- Proof: at `4ba334b` setting `DST_TRACE_OUT` writes no file. After the fix, all five traces conform.
- Scenario: S6
- Worth fixing: Jev fix-now 0.76, low confidence (0.84 / 0.15 / 0.01); user: fix now, 2026-12-06 ("all the feedback also look correct")
- Triage: The walk avoids actions where the code and the model differ by abstraction (release limit 2 vs 3, verdict limit 2 vs 3, escalation at 2 vs 3, `owner.decide.*`): they are not in the trace.
- Fix: `DST_TRACE_OUT=<file>` writes a seeded random walk over the model's enabled actions, executed on real SQLite and projected to model states: base file (via `task.meta.dstTrace`) for `plans.mjs`, `<file>.run.jsonl` for `plans-run.mjs`. Proof: Seeds 1, 7, 11, 42, 1234: `Trace conformance PASS` for both parts (draft 9 steps each; run 42/28/21/113/44 steps). `plans.mjs` and `plans-run.mjs` untouched. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: seeds 1, 7, 11, 42, 1234: plans.mjs and plans-run.mjs trace conformance PASS; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## FB-12: Approving, rejecting or verifying does not say which revision was seen
- Status: verified
- Reopens: 0
- Severity: blocker
- Source: indicate
- Follows: D-3
- User impact: if a planner saves and submits a new revision while the owner is reading the old one, the owner's Approve lands on the revision they never read; a verifier's verdict lands on the wrong revision the same way.
- Said: "D3 yes fix this too"
- Finding: `PlanAction` `approve`, `reject`, `hand_over`, `validate` carry no revision (`contract.ts:146-162`); `plan-moves.ts:115-123,239` act on whatever is current. Probe p4 (INFO) recorded a late approve on r2.
- Expected (D70): `approve`, `reject`, `hand_over` and `validate` carry `rev`, the revision their actor saw. The store compares it with `current_rev` (for `hand_over`, with `approved_rev`) inside the same transaction; a mismatch returns `{ kind: "stale" }` and writes nothing (no decision, validation, or status change). `isLegal` gives the same answer for the same input (R11), and `nextActions` / `checkMoves` / the sim and brain-agreement pass the revision they read. A missing `rev` is refused by the contract type.
- Re-verify probes: `p10.ts` (late validate on r1 while r2 is current → stale, no r2 validation; late approve and late reject on r1 while r2 pending → stale, plan stays pending with no approval; approve with rev 2 → done, `approvedRev` 2). Must exit 0.
- Must not break: shared list; `plan-moves.test.ts` D53 arrows and R16; brain-agreement on all 7,703 states (callers in tests pass the current revision).
- Proof: `node .scratch/waiter-board/evidence/slice-4-probes/p10.ts` — exits 1 at `4ba334b` (late validate `done`), must exit 0 after the fix.
- Scenario: S2
- Worth fixing: skipped: user's own words ("D3 yes fix this too"); user: fix now, 2026-12-06
- Triage: DECISION for indicate: `slice-4-probes/fixture.ts` `seed()` calls approve and hand_over without `rev`, so p1 and p3 stop at setup (`stale`) against the unmodified fixture. A tolerant runtime check is blocked by lint (no-undefined, no-unnecessary-condition). I ran p1 and p3 with a fixture copy passing `rev: 1` (evidence folder); please update the fixture.
- Fix: `approve`, `reject`, `hand_over`, `validate` carry `rev`; plan moves return `stale` with the current (or approved) revision, nothing written; `isLegal`, the sim oracle, brain-agreement and sim callers pass it. Proof: p10 at 4ba334b: exit 1 (late validate done). After: exit 0. Unit test in `plan-moves.test.ts`; brain-agreement tries rev+1 for each. Gate at HEAD 938e391: `pnpm exec vitest run modules/plans` 124/124; `DST_SEEDS=300` plans sim violations=0, crash points 343/405/368, races 179/49/154; `pnpm run check` RESULT: PASS (via run-check).
- Verified: 2026-12-07 re-verify 1 — PASS: p10 exit 0; p4 retired as superseded; gates at `c30925e` (worktree tstack-1119f8ae): `modules/plans` 126/126, DST 300 seeds 0 violations (races busy 179, same-version 49, stale-save 154), `pnpm run check` RESULT: PASS (evidence/slice-4-reverify-1/).

## D-1: Router plan check, the to-do list or the legality rule?
- Status: resolved
- Source: code-review
- User impact: decides whether the router may submit a draft nobody has verified yet, when the brain's to-do list says "verify" first.
- Finding: Spec + State Bugs. R8 says `checkMoves` accepts a list "only when every move is legal in turn" by `isLegal`. Repair `368599e` added a to-do-list gate for router moves (`check-moves.ts:249-251,553-585`), so `checkMoves([submit], "router")` is refused while `isLegal(submit, router)` is ok (`p2b.ts` exits 1). The model's INV-017 text agrees with the code: "the router acts only on listed actions".
- Options: (a) keep the gate: the router only takes listed actions, and R8's wording is amended to match INV-017 (ledger supersession; `p2b.ts` is retired). (b) Follow R8 to the letter: `checkMoves` uses `isLegal` only, and the router's choice of what to do next lives in ticket 09's router. Recommended: **a**, because the model and the code already agree and a router that skips verify is not wanted.
- Your call: a ("d1 a", 2026-12-06) → D71 in the ledger. No code change; `p2b.ts` renamed `p2b-retired-D71.ts`. FB-2's fix must keep the router to-do gate.

## D-2: The design model fails its own dead-branch and mutant-coverage checks
- Status: resolved
- Source: indicate
- User impact: none at run time. The formal CLI now marks `plans-run.mjs` and the combined `waiter-board.mjs` FAIL: every invariant and PRG-004 pass, but two actions can never fire, and some invariants have no mutant that breaks them.
- Finding: `plans-run`: `Unreachable actions (dead branches): router.review.s0.A, router.review.s1.A` (42,977 states, all 7 invariants + PRG-004 pass). Mutant coverage: `plans` omits INV-018, INV-021; `plans-run` omits INV-016, INV-019, INV-022 (all 6/6 mutants killed). Logs: `evidence/slice-4-formal/`.
- Options: (a) indicate fixes the model in this session: drop or reshape the dead `router.review` branch for session A, and add mutants for the uncovered invariants. Then rerun, re-export `model-states.json` if the state set changes, and rerun brain-agreement. (b) Accept as a known gap and ticket it under [12 Judge crash fences](wayfinder/12-judge-crash-fences-hardening.md)-style hardening. Recommended: **a**, because model files belong to indicate and a FAIL verdict should not carry into ticket 09.
- Your call: a ("D2 fix this", 2026-12-06). Fixed in indicate: `router.review.*.A` now exists only in the fresh-eyes mutant; each part checks the properties it can break (INV-016, INV-019 draft; INV-018, INV-021 run); a run-part INV-022 mutant; plan mutants added to `waiter-board-mutants.mjs`. Result: `plans` 7,722 states PASS, 6/6; `plans-run` 42,977 states PASS, 7/7; `waiter-board` 60,546 states PASS, 33/33; no dead branch, full mutant coverage. Same 7,703 fixture states (`model-states.json` left as committed). Logs `evidence/slice-4-formal/d2-*.log`.

## D-3: Approving or verifying does not say which revision was seen
- Status: resolved
- Source: code-review
- User impact: when the owner clicks Approve on revision 1, and in the meantime a planner saved revision 2 and the router submitted it, the store approves revision 2, which the owner never read. The same happens to a verifier's verdict.
- Finding: State Bugs; probe `p4.ts` (INFO): a late `approve` recorded r2. `PlanCommand`/`PlanAction` carry no revision for `approve`, `reject`, `hand_over` or a validation (`contract.ts:146-162`, `plan-moves.ts:115-123,239`). D53 does not ask for one.
- Options: (a) amend D53 now: `approve`, `reject`, `hand_over` and validations carry the revision the actor saw, and a mismatch is refused (`stale`). Fix it in this slice as a new FB. (b) Leave it to [11 The board runs a plan](wayfinder/11-the-board-runs-a-plan.md) (approval screen) and [10 Agents plan a card](wayfinder/10-agents-plan-a-card.md) (verifier), as a comment on each. Recommended: **a**, because the store contract is cheaper to change now than after 09–11 build on it.
- Your call: a ("D3 yes fix this too", 2026-12-06) → D70 in the ledger, FB-12.
