PLAN READY (plan gate rerun 5 + author fixes, 2026-12-10)

# Verification: Agents plan a card (ticket 10)

Plan: `plans/10-agents-plan-a-card.md` (round-1 copy `plans/10-agents-plan-a-card.r1.md`). Run by a fresh read-only sub-agent (sa-3); it could not write this file, so the author recorded its findings verbatim in substance. `plan-lint` gate mode: PASS (0 errors, 0 warnings). CONTEXT.md terms present (`CONTEXT.md:142–186`).

## Plan gate

### F-001 - Walking skeleton cannot open a plan ❌
- Plan says: Step `guides-and-plan-moves` "owner's `@waiter plan …` opens a Plan".
- Code says: `modules/judge/lib/plan-moves.ts` → `validatePlanMoves`: "plan moves require an open plan on the card"; `plan-outbox.ts` cannot create one; fixture pre-opens (`modules/cli/tests/board-plans-wiring-helpers.ts:104`); `moves.ts` requires one chat move per ping.
- Kind: fact-fix. Fix: replay-safe plan open in the outbox; tests start with no plan; member path specified.

### F-002 - Findings cut omits persistence, consumers and identities ❌
- Code says: `concerns` readers in `plan-store-rows.ts`, `plan-store-writes.ts`, `tk-step-ops.ts`, `parse-tk.ts`, `check-moves-legality.ts`, `plan-moves.ts`, `sim/runner/plans-{db-rows,drive,ops,trace-world,trace-moves,move-e2e-actions}.ts`; verifier `work start` (`tk-work-ops.ts:91–102`) returns no earlier findings.
- Kind: fact-fix. Fix: list every reader; key findings by revision and number; return earlier findings to the verifier; legacy blank `not_ready` and forced plans.

### F-003 - Escalation has no end-to-end path ❌
- Code says: `next-actions.ts:85` `decide_escalation` takenBy person; `check-moves-legality.ts:130` owner actor only.
- Kind: fact-fix. Fix: trusted ping-author binding, schema, outbox, tests for member refusal and submit refusal.

### F-004 - Session upload and resume cross incompatible boundaries ❌
- Code says: `/v1/tk` body cap 1 MiB (`tk-http.ts` → `MAX_BODY_BYTES`); `resumeWords` passes `resumeFrom` as a path.
- Kind: fact-fix. Fix: dedicated upload route with its own cap, session discovery, materialize stored run into a file.

### F-005 - Summary and grant not wired through the durable decision ❌
- Code says: `pi-judge.ts:312` forwards only `params.moves`; `router.ts:721–755` commits a bare move array; `scripts/judge-probe.ts:54`.
- Kind: fact-fix. Fix: summary in runner outcome + `judge_session` column; `uptoSeq` from the prompt snapshot; gate both tools and recheck at commit; extract from the 785-line router.

### F-006 - Version bump does not upgrade v2 ❌
- Code says: `modules/triggers/lib/adapters/store.ts` upgrade handles v0/v1 only, writes `user_version = 2`.
- Kind: fact-fix. Fix: explicit v2→v3; incremental plan schema versions per step.

### F-007 - Pauses and deadlines need executable contracts ❌
- Code says: claim takes the oldest requested row (`plan-work-rows.ts` → `readNextWork`); no kill in the launcher; fakes `sim/doubles/sim-run-launcher.ts`, `board-plans-wiring-helpers.ts:132`, `sim/plans-move.sim.ts:127`.
- Kind: fact-fix. Fix: filter pauses in the claim; process-tree stop; exit/error evidence; update fakes.

### F-008 - DST and proof underspecified ❌
- Kind: fact-fix. Fix: per-model trace outputs, projections, all actions required instead of 0.9 coverage, armed floors, HITL A/B controls.

### F-009 - Carry-over and hidden files ⚠️
- Kind: fact-fix. Fix: edges explicit, `PLAN_LOOP` gates and worker model, `parse.ts`/entries, guide arg vs token, repeatable flags, split proof closeout from the pause step.

## Author edits after round 1
- All nine fixed in `plan.md` (round 2 text); D94 records the member path as an `escalate` to the owner (no store question without a plan). Probe added for where Pi records a setup failure (no `errorMessage` found in the last 400 local sessions).

## Plan gate (rerun 1)

Fresh sub-agent sa-4. F-006 closed; F-009 carried ⚠️; F-001, F-002, F-003, F-004, F-005, F-007, F-008 still open (narrower: owner-ping binding and `JudgePlans.open` port; finding keys across sessions and two more fixtures; trusted actor through `checkMoves` → `plan-moves.ts:199` and the tool schema `pi-judge.ts:87`; `tk-server.ts:132` JSON-parses every body and `board-plans.ts:89` gives the launcher no session reader; `uptoSeq` must be persisted with the summary since restart replay rebuilds from current chat `router.ts:396–415`; launch rejection bypasses `checkRun` `dispatcher.ts:183–215`; trace projection).

New: F-010 ❌ decision (finding numbers when two sessions validate one revision), F-011 ❌ decision (bind a new-plan move to an owner ping and the exact plan at replay), F-012 ❌ fact-fix (HITL fresh control cannot switch program: only Pi ships), F-013 ❌ fact-fix (no persisted `escalated`; observe refusals; compound replay), F-014 ❌ fact-fix (AC2 question → answer → revision 2 not in the skeleton; `work start` returns no questions), F-015 ❌ decision (legacy forced plans with blockers past submit), F-016 ❌ decision (60k summary trigger vs the judge model's context window, `prompt.ts:109–111`), F-017 ❌ fact-fix (suite is `modules/triggers/tests/judge-upgrade.test.ts`; include `modules/triggers/lib/judge-rows.ts`).

Round limit reached (2 rounds): open decisions return to the grill (draft-plan Step 6).

## Plan gate (rerun 2)

Fresh sub-agent sa-5 on round 3. Closed: F-004, F-006, F-010, F-011, F-012, F-015, F-016, F-017. Still open then fixed in round 4 text: F-001 (plan id carried through `router.ts` commit/`replayUnposted` and `reply-poster.ts`), F-002 (three more test callers), F-003 (`checkMoves` maps `decide_escalation`; owner id from `TKITCHEN_BOARD_OWNER_GITHUB_ID`), F-005 (`judge-turn.ts` `outcomeFor`, `reply-poster.ts` `commitAndPost`), F-007 (no console capture: exit-code file + session file `errorMessage`, probe first), F-008/F-013 (`--partial-state`, unit-crossing `judgeRead`), F-014 (rev 1 → question → answer on the owner's behalf → rev 2 with `answersRead`/`incorporates`; refused answer escalates). F-009 carried ⚠️ then fixed (`guide <role>` command kind before `runTk`). New: F-018 ❌ fixed (meter counts summary, pings, push, tool output); F-019 ❌ fixed by default (override only lowers the cap); F-021 ❌ fixed (three tools only, untrusted wrapping); F-022 ❌ fixed (planner gets `edit write`, Q19 flipped to b); F-020 ❌ decision → user (flip criterion for resume vs fresh).

## Plan gate (rerun 3–5)

- Rerun 3 (sa-6): closed F-001, F-002, F-005, F-019, F-020, F-022; new F-023 (HITL replan), F-024 (pingless replacement → D104 from map D89).
- Rerun 4 (sa-7): closed F-003, F-008 (model gained `launchRejected`, `lateCalled`; 1,332 states, 7/7), F-014, F-024; F-009/F-021 carried ⚠️.
- Rerun 5 (sa-8): closed F-007 (probe through the real wrapper; probe result itself is the first checkbox of Step `failure-pauses`), F-013, F-018, F-009. F-023 fixed by the author after rerun 5: replan closes through `closeDenial` for a judge acting for the owner, with an idempotent open. F-024 ⚠️ fixed: `plan.to` optional, `replan.to` required.
- Verdict: no ❌ left. Carried ⚠️: F-021 (assert the model-visible tool list after extensions bind; in Step `judge-summary-and-gate`).
