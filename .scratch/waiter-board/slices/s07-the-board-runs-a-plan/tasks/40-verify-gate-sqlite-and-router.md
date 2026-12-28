---
repo: tkitchen
step: verify-gate-and-plan-actions
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D108, D110, D114]
status: ready-for-agent
blocked_by: [39-verify-gate-and-reject-domain.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `verify-gate-and-plan-actions` (SQLite persistence for `verify_requested_rev`/`plan_seq`/`previousRevision`/`pauses` + `MechanicalAdvancer` + existing sim updates)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Persist `verify_requested_rev`, `plan_seq` (bumped on every plan, revision, work, and pause write including host-scope pauses), and `previousRevision` + `pauses` on `SqlitePlanStore.view(cardId)`, wire `MechanicalAdvancer` + `formatPlannerNote` in `modules/router/`, and update existing SQLite/router/sim suites for D114 and mandatory Reject comments. Covers `11-the-board-runs-a-plan/R3`, `R4`, `R5`, `R10`, `D108`, `D110`, `D114`, `INV-036`, `INV-037`.

## Decisions and invariants

- `D110`: `SqlitePlanStore.view(cardId)` returns `previousRevision` (`currentRev - 1`), `pauses`, `findings`, and monotonic `planSeq` in one read.
- `D114`: `MechanicalAdvancer` queues verifier work only after `verify_requested_rev === currentRev`; `formatPlannerNote` states `"saved; ready for Verify Plan"` when verification is not queued.
- `INV-036` / `INV-037`: Enforced across real SQLite commits, restarts, and router passes.

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/plans/lib/adapters/ (plan-store-rows.ts, plan-store-writes.ts, plan-work-store.ts, work-pause.ts, sqlite-plan-store.ts):
  //   readPlan / writeLifecycle / writeRevision persist plan.verify_requested_rev and bump plan.plan_seq = plan_seq + 1.
  //   plan-work-store.ts & work-pause.ts bump plan_seq on work/run/pause commits (host-scope pauses bump plan_seq on every open plan).
  //   buildPlanView returns { ...existing, previousRevision: PlanDraft | null, pauses: readonly WorkPause[], planSeq: number }.
  // modules/router/lib/mechanical.ts & modules/router/lib/routing.ts:
  //   MechanicalAdvancer follows nextActions (0 verifier work before request_verify); formatPlannerNote reports "saved; ready for Verify Plan" when verification is not queued.
  ```
- **Left to implementer:** internal SQL query helper organization inside `modules/plans/lib/adapters/` and test-helper refactoring in existing sim drivers.
- **Verified paths and callers:**
  - `modules/plans/lib/adapters/plan-store-rows.ts`, `plan-store-writes.ts`, `plan-work-store.ts`, `work-pause.ts`, `sqlite-plan-store.ts` (`required edit`)
  - `modules/router/lib/mechanical.ts`, `modules/router/lib/routing.ts` (`required edit` — real production router consumer)
  - Existing tests/sims updated for D114 + mandatory `reject.reason`: `modules/plans/tests/sqlite-plan-store*.test.ts`, `modules/router/tests/plan-router*.ts`, `modules/cli/tests/board-plans-wiring*.ts`, `sim/plans*.sim.ts`, `sim/agents-plan.sim.ts`, `sim/runner/plans-*.ts`, `sim/runner/agents-plan-actions.ts`.
- **Scope fence (Must NOT build):** Do not add browser HTTP `/v1/cards/:id/plan` routes or `plan_updated` SSE frames yet (Task 41).
- **Tests, fixtures, commands, and blockers:** Blocked by `39-verify-gate-and-reject-domain.md` (consumes `verifyRequestedRev`, `planSeq`, `request_verify`, and mandatory `reject.reason` types/domain functions).

## Acceptance criteria

- [ ] `R3` / `R4` / `R5` / `R10` / `INV-036` / `INV-037`: `SqlitePlanStore` persists `verify_requested_rev` across reopen, bumps `plan_seq` on plan/work/card-pause/host-pause writes, returns `previousRevision` + `pauses` + `planSeq` from `view(cardId)`, and `MechanicalAdvancer` skips verifier until `request_verify` then auto-queues verifier on blocker-fix saves.
  - Run: `pnpm exec vitest run modules/router/tests/verify-gate-router.test.ts modules/plans/tests/sqlite-plan-store.test.ts && DST_SEEDS=60 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board-plan-ui.sim.ts`
  - Test: `modules/router/tests/verify-gate-router.test.ts` -> `skips verify until request_verify and carries verify forward across SQLite reopen`
  - Expected: 0 verifier work before `request_verify`; verifier queued after `request_verify` and after blocker-fix `save`; `planSeq` rises on every write including host pause; DST reports `violations=0`.
  - Fails when: `verify_requested_rev` is lost on SQLite reopen, host pause does not bump `planSeq`, or `MechanicalAdvancer` fires mid-grill.
- [ ] Existing `plans`, `router`, `plans-move`, and `agents-plan` sims pass with D114 + mandatory Reject comments.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any updated existing sim or unit suite fails.

## Blocked by

- Local: `39-verify-gate-and-reject-domain.md` (consumes pure domain `request_verify`, `verifyRequestedRev`, and `reject.reason` rules).
