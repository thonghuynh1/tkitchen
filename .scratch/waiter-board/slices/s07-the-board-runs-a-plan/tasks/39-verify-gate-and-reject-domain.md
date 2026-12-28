---
repo: tkitchen
step: verify-gate-and-plan-actions
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D108, D114]
status: ready-for-agent
blocked_by: [38-core-human-required-and-actor-snapshot.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `verify-gate-and-plan-actions` (pure domain `request_verify`, mandatory Reject comment, `nextActions` gate, `latestDecisionRev` exclusion)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Implement pure domain rules in `modules/plans/lib/` for explicit `request_verify` (`verifyRequestedRev`), mandatory non-empty `reject.reason`, `nextActions` / `check-moves-legality` verify gating, draft blocker-fix carry-forward in `revisions.ts`, `addQuestion` clearing, and `latestDecisionRev` excluding `request_verify` (preserving Slice 6 `INV-031`), updating pure `modules/plans/tests/` unit suites and extending `sim/board-plan-ui.sim.ts` for `INV-036` and `INV-037`. Covers `11-the-board-runs-a-plan/R4`, `R5`, `R9`, `R10`, `D108`, `D114`, `INV-031`, `INV-036`, `INV-037`.

## Decisions and invariants

- `D108`: Reject requires a non-empty comment (blank comment refused with no state change); stale `rev` on Approve/Reject/Hand over/Request verify returns `stale`.
- `D114`: Explicit `request_verify` (`owner`/`editor`, 0 open questions) gates router `verify`; blocker-fix draft saves carry `verifyRequestedRev` forward; `addQuestion` and `reject` clear it.
- `INV-031`: `latestDecisionRev` ignores `request_verify` so 3 consecutive `not_ready` checks still trigger `escalationDue`.
- `INV-036`: Approve/Reject/Hand over with a stale `rev` or empty Reject comment changes nothing.
- `INV-037`: Fresh verifier never runs on a draft until `owner`/`editor` clicks `Verify Plan` with zero open questions.

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/plans/lib/contract.ts
  // Plan gains: readonly verifyRequestedRev: number | null; readonly planSeq: number;
  // NextActionKind adds: "request_verify"
  // PlanAction adds: { readonly kind: "request_verify"; readonly rev: number }
  // PlanAction "reject" requires: { readonly kind: "reject"; readonly rev: number; readonly reason: string }
  // PlanView gains: readonly previousRevision: PlanDraft | null; readonly pauses: readonly WorkPause[]; readonly planSeq: number;
  // Transition rules:
  //   request_verify: owner/editor only (agent/router/judge -> human_required); status === "draft", currentRev > 0, rev === currentRev (else stale), !hasOpenQuestion (else refused); sets verifyRequestedRev = currentRev, records plan_decision(kind = 'request_verify').
  //   applyValidSave: carries verifyRequestedRev = nextRev iff plan.status === "draft" && plan.verifyRequestedRev === plan.currentRev; else null.
  //   addQuestion & reject: set verifyRequestedRev = null; reject refuses reason.trim() === "".
  //   latestDecisionRev: excludes kind === "request_verify".
  //   nextActions & verifyAsRouter: router "verify" only when verifyRequestedRev === currentRev; otherwise person "request_verify".
  ```
- **Left to implementer:** internal helper decomposition inside pure `modules/plans/lib/` functions.
- **Verified paths and callers:**
  - `modules/plans/lib/contract.ts`, `revisions.ts`, `questions.ts`, `plan-validation.ts`, `plan-moves.ts`, `next-actions.ts`, `check-moves-legality.ts` (`required edit` — 7 pure domain files, real production exports consumed by `SqlitePlanStore` and `MechanicalAdvancer`)
  - Existing pure plan tests updated for D114 + mandatory `reject.reason`: `modules/plans/tests/` (`brain-agreement*.ts`, `next-actions.test.ts`, `plan-moves.test.ts`, `check-moves*.test.ts`, `seeded-store.ts`)
- **Scope fence (Must NOT build):** Do not modify SQLite persistence adapters or `modules/router/` yet (Task 40) or browser HTTP routes (Task 41).
- **Tests, fixtures, commands, and blockers:** Blocked by `38-core-human-required-and-actor-snapshot.md` (consumes `human_required`, `Actor`, and `request_verify` `PlanDecisionKind`).

## Acceptance criteria

- [ ] `R4` / `R10` / `INV-037` / `INV-031`: `nextActions` and `isLegal` emit/allow router `verify` only after `request_verify` with 0 open questions; `applyValidSave` carries `verifyRequestedRev` on draft blocker fixes; `addQuestion` clears it; 3 consecutive `not_ready` validations still trigger `escalationDue` (`INV-031`).
  - Run: `pnpm exec vitest run modules/plans/tests/verify-gate.test.ts modules/plans/tests/next-actions.test.ts modules/plans/tests/brain-agreement.test.ts`
  - Test: `modules/plans/tests/verify-gate.test.ts` -> `gates verify on request_verify, carries forward on blocker fix, and preserves 3-check escalationDue`
  - Expected: `request_verify` refused with open Q1; router `verify` refused before `request_verify` and allowed after; `escalationDue` fires on 3rd blocked check.
  - Fails when: `nextActions` emits `verify` without `request_verify` or `request_verify` delays `escalationDue`.
- [ ] `R5` / `R9` / `INV-036`: `applyPlanAction` refuses blank `reject.reason`, clears `verifyRequestedRev` on valid `reject`, refuses stale `rev` with `{ kind: "stale" }`, and `sim/board-plan-ui.sim.ts` holds `INV-035..INV-037` with armed floors and trace output.
  - Run: `pnpm exec vitest run modules/plans/tests/plan-moves.test.ts modules/plans/tests/check-moves.test.ts && DST_SEEDS=60 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board-plan-ui.sim.ts`
  - Test: `modules/plans/tests/plan-moves.test.ts` -> `requires non-empty reject comment and rejects stale rev`
  - Expected: Blank reject returns `refused`; stale `rev` returns `stale`; DST reports `violations=0`.
  - Fails when: Blank reject succeeds or stale `rev` mutates plan state.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any pure plan test or check fails.

## Blocked by

- Local: `38-core-human-required-and-actor-snapshot.md` (consumes `human_required`, `Actor`, and `'request_verify'` in `PlanDecisionKind`).
