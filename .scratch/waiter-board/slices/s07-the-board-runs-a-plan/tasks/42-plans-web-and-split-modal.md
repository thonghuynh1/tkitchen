---
repo: tkitchen
step: split-modal-and-plan-plugin
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D105, D106, D107, D111]
status: ready-for-agent
blocked_by: [41-browser-plan-routes-and-dst-trace.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `split-modal-and-plan-plugin` (web entry, Big Split Modal shell, Members role dropdown, monotonic `planSeq` SSE sync)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Add `modules/plans/web.ts` (per `.dependency-cruiser.mjs`), replace the below-board `CardChatPanel` with the **Big Split Card Modal** (`Chat` left | `CardWorkspacePlugin` right-pane slot), add the **Members** popover with `editor | viewer` role dropdowns, wire `fetchCardPlan` / `actOnCardPlan` / `updateMemberRole` + monotonic `planSeq` SSE handling (`plan_updated`, `card_members_updated`, `card_removed`), and update `web-e2e.test.ts` selectors. Covers `11-the-board-runs-a-plan/R1`, `R6`, `R11`, `D105`, `D106`, `D107`, `D111`, `INV-038`.

## Decisions and invariants

- `D105` / `D106`: Clicking a card opens a Big Split Modal (`Chat` left | `CardWorkspacePlugin` right-pane slot) backed by `kitchen.db` via `/v1/cards/:cardId/plan*`; board stays steady underneath (no below-board panel).
- `D107`: Members popover lets the owner change each non-owner member between `editor` and `viewer` via dropdown; `viewer` sees a read-only chat notice.
- `D111` / `INV-038`: Open modal `planSeq` never rolls back on out-of-order HTTP responses; `card_removed` closes the modal immediately and demotion to `viewer` downgrades controls live.

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/plans/web.ts (new — sole browser entry into modules/plans per web-reaches-app-through-web-entries)
  export interface WebPlanView { readonly plan: WebPlan; readonly revision: WebPlanDraft | null; readonly previousRevision: WebPlanDraft | null; readonly steps: readonly WebPlanStepItem[]; readonly questions: readonly WebPlanQuestion[]; readonly validation: readonly WebPlanValidation[]; readonly pauses: readonly WebWorkPause[]; readonly actions: readonly WebNextAction[]; readonly planSeq: number; }
  export function parseWebPlanResponse(raw: unknown): { readonly plan: WebPlanView | null; readonly role: CardRole } | null;
  // src/lib/workspace-plugins.ts (new — placeholder for 06-card-shows-its-work-dag and 17-playwright-verification-station)
  export interface CardWorkspacePlugin { readonly id: string; readonly label: string; readonly isAvailable: (ctx: WorkspacePluginContext) => boolean; readonly render: (ctx: WorkspacePluginContext) => React.JSX.Element; }
  export const WORKSPACE_PLUGINS: readonly CardWorkspacePlugin[];
  // src/lib/board-api.ts: fetchCardPlan(cardId), actOnCardPlan(cardId, body), updateMemberRole(cardId, memberId, role)
  // src/lib/board-state.ts: shouldApplyPlanFetch(currentSeq: number, incomingSeq: number): boolean; updateCardMembersInList(...)
  // src/components/card-split-modal.tsx (new), src/components/card-members-popover.tsx (new)
  // DOM contract preserved for existing E2E: data-testid="card-chat-panel", button[aria-label="Open chat for <title>"], button[aria-label="Close chat"].
  ```
- **Left to implementer:** modal dialog backdrop/responsive CSS classes, popover positioning styling, and keyboard `Escape` handler plumbing.
- **Verified paths and callers:**
  - `modules/plans/web.ts` (new) (`required edit`)
  - `src/lib/board-api.ts`, `src/lib/board-state.ts`, `src/lib/workspace-plugins.ts` (new) (`required edit`)
  - `src/components/card-split-modal.tsx` (new), `src/components/card-members-popover.tsx` (new), `src/components/card-chat-panel.tsx`, `src/app.tsx` (`required edit` — real production UI wired end to end)
  - `modules/board-http/tests/web-e2e.test.ts` (`required edit` — update member removal selector for Members popover and assert Big Split Modal open/close/demotion)
- **Scope fence (Must NOT build):** Do not keep the below-board `CardChatPanel` layout (Explicit Deletion), do not read/write any separate per-card decisions file (Explicit Deletion), do not build Work DAG (`06`) or Playwright verification station (`17`), and keep all `src/` unit tests inside `src/tests/` (Node-only Vitest).
- **Tests, fixtures, commands, and blockers:** Blocked by `41-browser-plan-routes-and-dst-trace.md` (consumes `/v1/cards/:cardId/plan*`, `plan_updated`, and `card_members_updated`).

## Acceptance criteria

- [ ] `R11` / `INV-038` / `D106`: `shouldApplyPlanFetch` rejects out-of-order older `planSeq` responses, `updateCardMembersInList` applies live `card_members_updated` frames, `WORKSPACE_PLUGINS` exposes the `CardWorkspacePlugin` registry, and `sim/board-plan-ui.sim.ts` holds `INV-038`.
  - Run: `pnpm exec vitest run src/tests/board-state.test.ts && DST_SEEDS=60 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board-plan-ui.sim.ts`
  - Test: `src/tests/board-state.test.ts` -> `ignores stale planSeq responses and updates member roles live`
  - Expected: Pure-Node unit tests and `INV-038` DST pass with 0 `depcruise` seam errors.
  - Fails when: Older `planSeq` overwrites newer state or `src/` imports `modules/plans/index.ts`.
- [ ] `R1` / `R6`: Headless Chromium E2E proves opening a card launches the Big Split Modal with zero below-board shift, owner toggles a member's role via the Members dropdown, and `card_removed` closes the modal immediately.
  - Run: `pnpm build:web && pnpm exec vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: `modules/board-http/tests/web-e2e.test.ts` -> `opens Big Split Modal, toggles member role, and closes modal on card_removed`
  - Expected: Vite build succeeds and all headless Chromium E2E tests pass.
  - Fails when: Below-board panel still renders, Members dropdown fails to update role, or `card_removed` leaves modal open.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Seam checks (`depcruise`), `knip`, or `oxlint` fail.

## Blocked by

- Local: `41-browser-plan-routes-and-dst-trace.md` (consumes `/v1/cards/:cardId/plan*`, `plan_updated`, and `card_members_updated`).
