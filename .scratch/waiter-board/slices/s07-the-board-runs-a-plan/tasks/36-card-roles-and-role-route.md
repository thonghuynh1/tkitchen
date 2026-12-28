---
repo: tkitchen
step: roles-and-human-gate
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D107]
status: ready-for-agent
blocked_by: []
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `roles-and-human-gate` (card roles + role route)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Deliver 3-role card membership (`owner | editor | viewer`) from `board.db` in-place migration through `CardService` (`setMemberRole`, `memberRole`, `moveCard` viewer refusal), `PATCH /v1/cards/:cardId/members/:userId/role`, and wire-safe `cards/web.ts`. Covers `11-the-board-runs-a-plan/R1` and `D107`.

## Decisions and invariants

- `D107`: 3-role card permissions (`owner | editor | viewer`), invite links default to `editor`, owner adjusts member roles via `PATCH /v1/cards/:cardId/members/:userId/role`, and `viewer` cannot move cards (`403`).

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/cards/lib/contract.ts & modules/cards/web.ts
  export type CardRole = "owner" | "editor" | "viewer";
  export interface CardMember { id: UserId; login: string; role: CardRole; }
  // CardService:
  //   memberRole(cardId: CardId, userId: UserId): CardRole | null
  //   setMemberRole(viewer: Viewer, input: { cardId: CardId; memberId: UserId; role: "editor" | "viewer" }): SetMemberRoleOutcome
  //   moveCard: returns { ok: false, reason: "forbidden" } when role === "viewer"
  // HTTP: PATCH /v1/cards/:cardId/members/:userId/role { role: "editor" | "viewer" }
  //   -> 200 { ok: true, card } | 400 (owner memberId or bad role) | 403 (non-owner) | 404 (not found)
  // SQLite board.db (card_members):
  //   role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor', 'viewer'))
  //   migration backfills role = 'owner' where user_id = cards.owner_id; createCard inserts 'owner'; redeemInvite inserts 'editor'.
  ```
- **Left to implementer:** internal SQL migration helper naming, JSON error string phrasing, and test fixture helpers (avoid `GLOSSARY.md` `_Avoid_` identifiers like `target` or `worker`).
- **Verified paths and callers:**
  - `modules/cards/lib/contract.ts`, `modules/cards/lib/service.ts`, `modules/cards/lib/adapters/sqlite-store.ts`, `modules/cards/web.ts` (`required edit`)
  - `modules/board-http/lib/adapters/card-routes.ts` (`required edit` — real HTTP consumer wired for `PATCH /v1/cards/:cardId/members/:userId/role`)
  - `src/lib/board-state.ts`, `sim/doubles/sim-board-stores.ts` (`required edit` — keep `WebCardMember.role` and `SimCardStore` compiling cleanly; `modules/cards/web.ts` defaults missing `role` to `"editor"` for backward wire compatibility until Task 44 updates the Fabric adapter)
- **Scope fence (Must NOT build):** Do not edit `modules/chat/` or `modules/live/` (Task 37), `modules/plans/` (Task 38), or add any mutable `workflow_state` column.
- **Tests, fixtures, commands, and blockers:** New tests `modules/cards/tests/card-roles.test.ts` and `modules/board-http/tests/card-role-route.test.ts` against real SQLite + real `startBoardServer`. No blockers.

## Acceptance criteria

- [ ] `R1` / `D107`: In-place `board.db` migration backfills card owners to `owner`, keeps existing non-owners as `editor`, new invites join as `editor`, `viewer` is refused on `moveCard` (`403`), and `PATCH /v1/cards/:cardId/members/:userId/role` lets only the owner toggle `editor <-> viewer`.
  - Run: `pnpm exec vitest run modules/cards/tests/card-roles.test.ts modules/board-http/tests/card-role-route.test.ts`
  - Test: `modules/cards/tests/card-roles.test.ts` -> `migrates owner and non-owner roles, blocks viewer moveCard, and toggles member role`; `modules/board-http/tests/card-role-route.test.ts` -> `owner changes role via PATCH and rejects non-owner or owner-target updates`
  - Expected: Owner row is `owner`, invited user joins as `editor`, owner `PATCH` returns `200 { ok: true, card }`, non-owner `PATCH` returns `403`, changing owner's own role returns `400`, viewer `PATCH /column` returns `403`.
  - Fails when: `owner` rows get `'editor'` after migration, `viewer` moves a card, or non-owner changes roles.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `pnpm run check` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any caller (`SimCardStore`, `ensureCardMember`) fails typecheck, lint, or seams.

## Blocked by

- None - can start immediately.
