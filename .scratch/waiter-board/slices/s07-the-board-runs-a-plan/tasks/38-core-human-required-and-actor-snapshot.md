---
repo: tkitchen
step: roles-and-human-gate
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D107]
status: ready-for-agent
blocked_by: [37-viewer-chat-and-answer-gates.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `roles-and-human-gate` (core `422 human_required`, `actor_snapshot`, `plan_schema` v5 → v6, initial `board-plan-ui` DST)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Upgrade `kitchen.db` (`plan_schema` v5 → v6 rebuilding `plan_decision` with `'request_verify'` and `actor_snapshot TEXT` and adding `plan.verify_requested_rev` + `plan.plan_seq`), extend `Actor` for human `editor` + `{ id, name, kind }`, enforce core `{ kind: "human_required" }` (HTTP `422` in `tk-context.ts`) while preserving Slice 6 D92 `decide_escalation`, and stand up `sim/board-plan-ui.sim.ts` proving `INV-035` on real temp-dir SQLite. Covers `11-the-board-runs-a-plan/R2`, `R8`, `D107`, `INV-035`.

## Decisions and invariants

- `D107`: Human `owner` and `editor` execute human plan moves; `agent`/`router`/`judge` fail at core with `human_required` (`422`), and every `plan_decision` persists an immutable `{ id, name, kind }` `actor_snapshot`.
- `INV-035`: Only human `owner` or `editor` mutates plan lifecycle or triggers `@waiter`; `viewer` and agents are refused (`403` / `422 human_required`).

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/plans/lib/contract.ts
  export type Actor =
    | { readonly id: UserId; readonly kind: "owner" | "editor"; readonly name?: string }
    | { readonly kind: "judge"; readonly onBehalfOf?: UserId; readonly onBehalfOfOwner?: boolean; readonly sessionId: SessionId }
    | { readonly kind: "router" }
    | { readonly kind: "agent"; readonly sessionId: SessionId };
  export type ActOutcome =
    | { readonly kind: "done"; readonly plan: Plan }
    | { readonly kind: "human_required"; readonly reason: string }
    | { readonly kind: "refused"; readonly reason: string }
    | { readonly kind: "stale"; readonly version: number };
  // modules/plans/lib/findings-contract.ts
  export interface ActorSnapshot { readonly id: string; readonly kind: Actor["kind"]; readonly name: string | null; }
  export type PlanDecisionKind = "request_verify" | "approve" | "reject" | "force_submit" | "hand_over" | "skip" | "close" | "decide_escalation";
  // PlanDecision gains: readonly actorSnapshot: ActorSnapshot | null;
  // kitchen.db plan_schema v5 -> v6:
  //   rebuild plan_decision table with CHECK (kind IN ('request_verify','approve','reject','force_submit','hand_over','skip','close','decide_escalation')) and actor_snapshot TEXT;
  //   add plan.verify_requested_rev INTEGER and plan.plan_seq INTEGER NOT NULL DEFAULT 1.
  // modules/board-http/lib/adapters/tk-context.ts -> actReply: maps outcome.kind === "human_required" -> HTTP 422 { ok: false, kind: "human_required", error: outcome.reason }.
  ```
- **Left to implementer:** internal snapshot serializer and SQL table-rebuild helper naming.
- **Verified paths and callers:**
  - `modules/plans/lib/contract.ts`, `modules/plans/lib/findings-contract.ts`, `modules/plans/lib/questions.ts`, `modules/plans/lib/plan-moves.ts` (`required edit`)
  - `modules/plans/lib/adapters/plan-store-schema.ts`, `plan-store-rows.ts`, `plan-store-writes.ts` (`required edit`)
  - `modules/board-http/lib/adapters/tk-context.ts` -> `actReply` (`required edit` — real `/v1/tk/*` production consumer returning `422` on `human_required`)
  - `sim/board-plan-ui.sim.ts` (new — real temp-dir SQLite `board.db` + `kitchen.db`, `VirtualClock`, `SeededIds`, `alwaysCheck: true`, `armedFloors`, Windows `rmSync` retry cleanup)
- **Scope fence (Must NOT build):** Do not gate `nextActions` on `verify_requested_rev` yet (Task 39) and do not add browser `/v1/cards/:id/plan` routes yet (Task 41).
- **Tests, fixtures, commands, and blockers:** Blocked by `37-viewer-chat-and-answer-gates.md` (consumes `CardRole`, `CardService`, and `ChatService` viewer gate in `sim/board-plan-ui.sim.ts`).

## Acceptance criteria

- [ ] `R2` / `R8` / `INV-035`: `applyPlanAction`, `SqlitePlanStore.act`, and `tk-context.ts -> actReply` allow `owner` and `editor`, return `{ kind: "human_required" }` (`422` over `/v1/tk/*`) when `agent`/`router`/`judge` attempts `approve`/`reject`/`hand_over`/`skip`/`force_submit`, preserve Slice 6 D92 (`judge` with `onBehalfOfOwner: true` on `decide_escalation`), and persist immutable `actor_snapshot` JSON on `plan_decision` across v5 → v6 SQLite upgrade.
  - Run: `pnpm exec vitest run modules/plans/tests/human-required.test.ts modules/judge/tests/plan-moves-outbox.test.ts`
  - Test: `modules/plans/tests/human-required.test.ts` -> `refuses agent and router with human_required and persists actor_snapshot across v5 to v6 upgrade`
  - Expected: Agent/router attempts return `human_required` with 0 rows written; `owner` and `editor` decisions persist `{ id, name, kind }`; D92 `plan-moves-outbox.test.ts` stays green.
  - Fails when: Agent gets generic `refused` instead of `human_required`, `actor_snapshot` is null, or D92 `decide_escalation` fails.
- [ ] `INV-035` DST: `sim/board-plan-ui.sim.ts` runs against real temp-dir SQLite (`board.db` + `kitchen.db`), drives `owner`, `editor`, `viewer`, and `agent` attempts with armed floors, exports trace, and holds `INV-035` with empty temp root.
  - Run: `DST_SEEDS=60 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board-plan-ui.sim.ts`
  - Test: `sim/board-plan-ui.sim.ts` -> `board-plan-ui DST holds INV-035 on real SQLite`
  - Expected: `violations=0`, non-zero armed counts for `viewer` and `agent` refusals, temp root empty.
  - Fails when: `INV-035` guard is relaxed or SQLite handles leak on cleanup.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any caller of `ActOutcome` or `Actor` fails typecheck or lint.

## Blocked by

- Local: `37-viewer-chat-and-answer-gates.md` (consumes `CardRole`, `CardService`, and `ChatService` viewer gate inside `sim/board-plan-ui.sim.ts`).
