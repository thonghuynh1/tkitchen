---
repo: tkitchen
step: split-modal-and-plan-plugin
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D105, D106, D108, D110, D114]
status: ready-for-agent
blocked_by: [42-plans-web-and-split-modal.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `split-modal-and-plan-plugin` (`Plan / Projections` right-pane workspace plugin)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Build and register the `Plan / Projections` right-pane workspace plugin inside `CardSplitModal` backed directly by `GET/POST /v1/cards/:cardId/plan*` — rendering clickable question options, working flow steps, revision diff (`previousRevision` vs `revision`), verifier findings (`blocker | warning`), pause banner, and action controls (`[Verify Plan]` disabled while open questions exist, `[Approve]`, `[Reject]` with required comment input, `[Hand over]`, `[Unpause]`, stale-rev `409` refresh toast, and `viewer` read-only mode). Covers `11-the-board-runs-a-plan/R3`, `R4`, `R5`, `R6`, `D105`, `D106`, `D108`, `D110`, `D114`.

## Decisions and invariants

- `D105` / `D110`: Single source of truth — Plan plugin renders `WebPlanView` from `kitchen.db` (zero separate decisions file) and posts clicks to `POST /v1/cards/:cardId/plan/act`.
- `D106`: Registered as the first `CardWorkspacePlugin` (`id: "plan"`) inside `WORKSPACE_PLUGINS`.
- `D108` / `D114`: `[Verify Plan]` enables once 0 open questions exist; `[Reject]` requires a non-empty comment; open blockers disable `[Approve]` / `[Hand over]`; `409 stale` refreshes to the latest revision with a banner.

## Implementation map

- **Boundary contract:**
  ```ts
  // src/components/plan-workspace-plugin.tsx (new)
  export function PlanWorkspacePlugin(props: WorkspacePluginContext): React.JSX.Element;
  export function planActionAvailability(plan: WebPlanView, role: CardRole): {
    readonly canVerify: boolean;
    readonly canApprove: boolean;
    readonly canReject: boolean;
    readonly canHandOver: boolean;
    readonly canUnpause: boolean;
    readonly canAnswer: boolean;
  };
  // src/lib/workspace-plugins.ts: registers { id: "plan", label: "Plan / Projections", isAvailable: () => true, render: PlanWorkspacePlugin }
  ```
- **Left to implementer:** line-diff visual presentation, flow node layout styling, and collapsible section CSS inside the right pane.
- **Verified paths and callers:**
  - `src/components/plan-workspace-plugin.tsx` (new) (`required edit`)
  - `src/lib/workspace-plugins.ts` (`required edit` — registers the live `plan` plugin consumed by `CardSplitModal`)
  - `modules/board-http/tests/web-e2e.test.ts` (`required edit` — headless Chromium proof of clickable Q1, Verify Plan, Approve, Reject with comment, and viewer read-only state)
- **Scope fence (Must NOT build):** Do not build Work DAG (`06`), Playwright verification station (`17`), or any separate decisions file; keep pure unit tests in `src/tests/plan-workspace-plugin.test.ts`.
- **Tests, fixtures, commands, and blockers:** Blocked by `42-plans-web-and-split-modal.md` (consumes `CardSplitModal`, `CardWorkspacePlugin`, `modules/plans/web.ts`, and `fetchCardPlan` / `actOnCardPlan`). Save a scannable screenshot of the live Split Modal + Plan plugin under `.verification-evidence/waiter-board/s07-split-modal/`.

## Acceptance criteria

- [ ] `R3` / `R4` / `R5`: Pure helpers in `planActionAvailability` disable `[Verify Plan]` while any question is open, disable `[Approve]` / `[Hand over]` while an open blocker exists, disable all plan writes for `viewer`, and refuse blank Reject comments.
  - Run: `pnpm exec vitest run src/tests/plan-workspace-plugin.test.ts`
  - Test: `src/tests/plan-workspace-plugin.test.ts` -> `computes legal controls per status, blocker, open question, and viewer role`
  - Expected: Every role/status/blocker/open-question combination returns the exact availability booleans.
  - Fails when: `[Verify Plan]` enables with open questions, `[Approve]` enables with a blocker, or `viewer` gets write controls.
- [ ] `R3` / `R4` / `R5` / `R6`: Headless Chromium E2E verifies clicking an option on Q1 updates both Chat and Plan pane live, `[Verify Plan]` enables after Q1 settles, blank Reject is blocked, Reject with comment returns to `draft`, and Approve / Hand over succeed on matching rev.
  - Run: `pnpm build:web && pnpm exec vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: `modules/board-http/tests/web-e2e.test.ts` -> `answers Q1, triggers Verify Plan, rejects with comment, and approves in PlanWorkspacePlugin`
  - Expected: Vite build succeeds and browser E2E assertions pass.
  - Fails when: Clicking Q1 does not update `kitchen.db` + Chat, blank Reject submits, or Approve does not call `/plan/act`.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any lint, seam, type, or test check fails.

## Blocked by

- Local: `42-plans-web-and-split-modal.md` (consumes `CardSplitModal`, `CardWorkspacePlugin`, `modules/plans/web.ts`, and `board-api.ts`).
