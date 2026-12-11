---
repo: C:/Hackathon/tkitchen
step: findings-and-hard-block
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D83, D84, D90, D92, D96, D98]
status: closed
blocked_by: [29-waiter-opens-a-plan-and-role-guides]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `findings-and-hard-block`
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

Verifiers record numbered blocker/warning findings; planners answer them; any open blocker stops `submit`, `force_submit`, `approve` and `hand_over`; three blocked checks in a row raise "blocker needs you"; the owner's chat answer becomes `decide_escalation` (revise) on the owner's behalf plus `revise`.

Covers `10-agents-plan-a-card/R6, R7, R15, R17, R21`, `INV-029`, `INV-031`, `PRG-006`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D84/D96**: findings are a list, each `blocker | warning` with text, numbered `<rev>.<n>` across the revision (whichever verifier session; `max(number) + 1` inside the write). Verdict is `not_ready` exactly when a blocker is open. `plan save` answers findings: addressed, or ignored with a reason. A verifier's `work start` lists every earlier finding with its answer. Verifier guide ceiling: an answered warning is not raised as a blocker unless that part changed. Planner guide: answer every open finding.
- **D83/D98**: `submit`, `force_submit`, `approve` and `hand_over` are refused while the revision they act on has an open blocker; warnings never block. Three blocked validations in a row → `decide_escalation` listed (D59 counter).
- **D92**: when the answering ping's chat-store author is the Host owner, the judge records `decide_escalation` `{ kind, to, reason: "revise" }` on the owner's behalf, then `revise`; a member's answer → `escalate`; `reason: "submit"` refused while a blocker is open.
- **D90**: v2 → v3 migration: `not_ready` with text → one blocker; `not_ready` blank → blocker "(no text recorded)"; `ready` with text → one warning; empty → none; legacy rows numbered by `at` then `session`; plan statuses unchanged (a force-submitted pending plan with a migrated blocker then cannot be approved, by D98).

### Contracts

- `PlanFinding { rev; number; level: "blocker" | "warning"; text; addressedRev: number | null; ignoredReason: string | null }`; `PlanValidation.findings` replaces `concerns`.
- Validate action `{ kind: "validate"; rev; findings: { level; text }[] }`. Save input `answers: ({ rev; number; addressed: true } | { rev; number; ignoredReason: string })[]`.
- CLI flags (repeatable, `parse-tk.ts:140–151` today has single-value fields): `step validate --finding blocker:"…" --finding warning:"…"`, `plan save --addressed 2.1 --ignored 2.2:"<reason>"`.
- `checkMoves(state, moves, actorOf: (move) => Actor)` replaces the `taker` parameter (`modules/plans/lib/check-moves.ts:258`): each judge move answering a ping carries `onBehalfOf` = that ping's chat-store author; router callers pass `() => actorFor(taker)`. `checkMoves` maps `decide_escalation` (judge taker, simulated with the same transition the store applies) so `decide_escalation` then `revise` pass in one batch. The same per-move actor is stored with the committed moves and used on replay.
- Schema `plan_schema` v3: `plan_finding (plan_id, rev, number, session, level CHECK IN ('blocker','warning'), text, addressed_rev, ignored_reason, PRIMARY KEY (plan_id, rev, number))`; `plan_validation.concerns` stays, no longer read.

### Callers of `concerns` (required edits)

`modules/plans/lib/contract.ts`, `plan-moves.ts`, `check-moves-legality.ts`, `adapters/plan-store-rows.ts`, `adapters/plan-store-writes.ts`, `adapters/plan-store-schema.ts`, `adapters/sqlite-plan-store.ts`; `modules/board-http/lib/adapters/tk-step-ops.ts`; `modules/cli/lib/parse-tk.ts`; tests/fixtures `modules/plans/tests/seeded-store.ts`, `modules/plans/tests/fixtures/*`, `modules/plans/tests/plan-moves-validation.test.ts:79–96`, `modules/router/tests/plan-router-fixture.ts`, `modules/router/tests/plan-router.test.ts:34,73`, `modules/board-http/tests/tk-validate-rev.test.ts`; sim `sim/runner/plans-db-rows.ts`, `plans-drive.ts`, `plans-ops.ts`, `plans-trace-world.ts`, `plans-trace-moves.ts`, `plans-move-e2e-actions.ts`. Judge: `moves.ts`, `modules/judge/lib/plan-moves.ts`, `plan-outbox.ts`, `adapters/pi-judge.ts` (`decide_escalation` schema).

## Acceptance criteria

- [ ] Findings and verdict
  - Test: `modules/plans/tests/plan-findings.test.ts` (new) → "warnings only → ready", "one blocker → not_ready", "two blockers and one warning are all stored and both blockers open", "two verifier sessions on rev 2 get 2.1 and 2.2", "save answers 2.1 addressed and 2.2 ignored with reason; 3.1 stays open"
  - Fails when: the verdict is taken from the verifier instead of computed, or numbers restart per session
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [ ] Hard block on every path into implementation (INV-029)
  - Test: `modules/plans/tests/plan-moves.test.ts` → "submit, force_submit, approve and hand_over each refused with an open blocker" (four cases, each asserting no state change)
  - Fails when: any one of the four skips the blocker check (mutant: `agents-plan-mutants.mjs` "force_submit is accepted while a blocker is open")
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [ ] Escalation and owner answer (INV-031, PRG-006)
  - Test: same file → "third blocked check lists decide_escalation", "warning-only validations never list it", "judge decide_escalation revise on behalf of the owner is legal, the same with a member's onBehalfOf refused, reason submit refused while blocked", "decide_escalation then revise in one checkMoves passes on the simulated state"; `modules/judge/tests/plan-moves-outbox.test.ts` → "replay after the escalation decision is written does not write it twice"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Escalation and owner answer (INV-031, PRG-006)" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Migration
  - Test: `modules/plans/tests/sqlite-plan-store-startup.test.ts` → "v2 → v3: not_ready with text → blocker, blank → '(no text recorded)', ready with text → warning, empty → none; two legacy sessions on one revision numbered by at then session; a force-submitted pending plan with a migrated blocker cannot be approved"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Migration" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] HTTP and CLI
  - Test: `modules/board-http/tests/tk-server.test.ts` → "validate with two findings", "save with --addressed and --ignored", "verifier work start lists earlier findings and answers"; `modules/cli/tests/tk-cli.test.ts` → "repeatable --finding flags reach the body in order"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "HTTP and CLI" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] DST seeds for this step
  - Run: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans.sim.ts sim/plans-move.sim.ts`
  - Expected: 0 violations with the `findings` shape; `pnpm test:sim` passes
  - Fails when: "DST seeds for this step" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Gate
  - Run: `pnpm exec vitest run modules/plans modules/board-http modules/judge modules/router && pnpm run check`
  - Expected: all pass; `RESULT: PASS`
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## QA review

- **Pass on re-review** at `95fd96ec577bca759b9fad240654fa67bbc8cf75`. Both verifiers now persist `not_ready` while one blocker remains open on their shared revision. The SQL-backed regression, focused tests, seeded sweep retry and replayed gate passed. See `F:/MyWork/tkitchen/.verification-evidence/issue-30-qa-rereview-95fd96e.md`.
- **Fail** at `d2bfd5478e32ac67fd1b6ce7c2866a4a0d21b27f`. A warning from a second verifier records `ready` while a blocker from the first verifier remains open on the same revision. Submission still refuses. The named suites and gate passed, but the two-session case does not assert the verdict. See `F:/MyWork/tkitchen/.verification-evidence/issue-30-qa.md`.

## Blocked by

- Local: `29-waiter-opens-a-plan-and-role-guides.md` (produces the owner-bound judge actor in `validateMoves` and the `{ planId, moves }` commit shape this task extends with `decide_escalation`; AC "decide_escalation then revise in one checkMoves" fails if the per-move actor is missing)
