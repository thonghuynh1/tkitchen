---
repo: tkitchen
step: needs-you-filter-and-badges
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D109]
status: ready-for-agent
blocked_by: [43-plan-workspace-plugin.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `needs-you-filter-and-badges`
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Attach a purely derived `needsYou` summary onto `GET /v1/cards` computed on read from `nextActions(facts)` + `listActivePauses(cardId)` (zero mutable `workflow_state` column), render the `All (N) | Needs you (M)` header filter toggle and per-card action badges while keeping the 3 human-moved Kanban columns intact, keep `fabric/apps/board.js` wire-compatible, and prove 0 UI violations across 8 viewports via `pnpm run verify:ui`. Covers `11-the-board-runs-a-plan/R6`, `D109`.

## Decisions and invariants

- `D109`: `"Needs you"` header filter toggle (`All | Needs you`) + per-card action badges derived purely on read from `nextActions(facts)` + `listActivePauses`; the 3 Kanban columns remain human-moved only (map D5).

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/cards/web.ts
  export type WebCardNeedsYouKind = "answer_question" | "request_verify" | "approve" | "hand_over" | "decide_escalation" | "paused" | "merge" | "step_failed";
  export interface WebCardNeedsYou { readonly kind: WebCardNeedsYouKind; readonly label: string; readonly tone: "amber" | "blue" | "red"; }
  // WebCard adds: readonly needsYou: WebCardNeedsYou | null;
  // GET /v1/cards (modules/board-http/lib/adapters/card-routes.ts):
  //   derives needsYou on read from planStore.view(card.id) + planStore.listActivePauses(card.id)
  //   (priority: paused -> answer_question -> decide_escalation -> request_verify -> approve -> hand_over -> merge -> step_failed; null when no planStore or no person action).
  // src/components/board-header.tsx -> BoardHeaderProps adds filterMode ("all" | "needs-you"), needsYouCount, totalCount, onChangeFilter.
  // src/components/card-item.tsx -> renders derived card.needsYou pill when non-null.
  // fabric/apps/board.js + board-helpers.js: emits member role ("owner" | "editor") and needsYou: null on hydrated cards so Dynamic Fabric stays compatible.
  ```
- **Left to implementer:** badge color utility classes and segmented-toggle markup styling inside the header and card surfaces.
- **Verified paths and callers:**
  - `modules/cards/web.ts` -> `WebCard`, `parseWebCard` (`required edit`)
  - `modules/board-http/lib/adapters/card-routes.ts` -> `routeCards` `GET /v1/cards` (`required edit` — real production endpoint deriving `needsYou`)
  - `src/components/board-header.tsx`, `src/components/card-item.tsx`, `src/app.tsx` (`required edit` — real production UI rendering toggle + badges and refreshing cards on `plan_updated` SSE)
  - `fabric/apps/board.js`, `fabric/apps/board-helpers.js` (`required edit` — emit `needsYou: null` for wire compatibility; `scripts/lib/board-ui-fixture.ts` stays compatible because `planStore` is optional on `BoardServerOptions`)
- **Scope fence (Must NOT build):** Do not add a `workflow_state` or `needs_you` SQLite column (Explicit Deletion), do not add a 4th Kanban column or auto-move cards across columns, and do not build Work DAG (`06`).
- **Tests, fixtures, commands, and blockers:** Blocked by `43-plan-workspace-plugin.md` (consumes full Split Modal + Plan plugin and `plan_updated` SSE handling in `src/app.tsx`).

## Acceptance criteria

- [ ] `R6` / `D109`: `GET /v1/cards` derives `needsYou` purely from `nextActions(facts)` + `listActivePauses` for open Q1, `request_verify`, `approve`, `hand_over`, and active `work_pause`, and immediately clears `needsYou` to `null` once acted on with zero `workflow_state` column in `board.db`.
  - Run: `pnpm exec vitest run modules/board-http/tests/needs-you-cards.test.ts`
  - Test: `modules/board-http/tests/needs-you-cards.test.ts` -> `derives needsYou from nextActions and pauses and clears it on action`
  - Expected: Each state produces the exact `{ kind, label, tone }`; handing over clears `needsYou` to `null`; `PRAGMA table_info(cards)` contains no `workflow_state` column.
  - Fails when: `needsYou` is persisted in `cards`, lags behind `planStore`, or misses paused cards.
- [ ] `R6` / `D109`: Board UI renders the `All | Needs you` filter toggle and card badges with 0 UI property violations across 8 viewports.
  - Run: `pnpm build:web && pnpm run verify:ui -- --no-screenshots`
  - Test: `scripts/verify-ui.ts` -> `0 violations`
  - Expected: `verify:ui` exits 0 with 0 violations across all 8 viewports; cards stay in 3 columns.
  - Fails when: Any viewport reports overflow, clipped controls, or missing badge/toggle.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any lint, seam, type, or test check fails.

## Blocked by

- Local: `43-plan-workspace-plugin.md` (consumes Split Modal, Plan plugin, and `plan_updated` SSE refresh in `src/app.tsx`).
