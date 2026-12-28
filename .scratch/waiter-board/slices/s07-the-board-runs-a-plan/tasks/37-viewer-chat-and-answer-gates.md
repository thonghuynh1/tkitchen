---
repo: tkitchen
step: roles-and-human-gate
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D107]
status: ready-for-agent
blocked_by: [36-card-roles-and-role-route.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `roles-and-human-gate` (viewer chat, retry, and answer gates)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Enforce `CardRole` across chat, waiter intake, and live SSE (`card_members_updated` broadcast on role changes) so a `viewer` can post plain chat messages but cannot create `@waiter` mailbox letters (`mentionsWaiter: false`), cannot retry waiter/judge pings (`403`), and cannot have chat answers claimed by workers via `buildMemberAnswerCheck`. Covers `11-the-board-runs-a-plan/R1` and `D107`.

## Decisions and invariants

- `D107`: A `viewer` can read and chat in the thread only — `@waiter` in viewer messages creates zero mailbox letter/Trigger, viewer retry returns `403`, and viewer chat lines are ignored by `buildMemberAnswerCheck`.

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/live/lib/contract.ts & modules/live/web.ts: add "card_members_updated" ({ cardId, members })
  // modules/board-http/lib/adapters/card-routes.ts: broadcast "card_members_updated" on PATCH /v1/cards/:cardId/members/:userId/role
  // modules/chat/lib/contract.ts -> ChatCardAccess adds:
  //   memberRole(cardId: CardId, userId: UserId): CardRole | null;
  // modules/chat/lib/service.ts:
  //   postEntry: when cards.memberRole(cardId, viewer.user.id) === "viewer", force mentionsWaiter = false and write 0 mailbox letters.
  //   retryWaiter: when role === "viewer", return { ok: false, reason: "forbidden" }.
  // modules/board-http/lib/adapters/chat-routes.ts -> retryWaiterReply:
  //   when cards.memberRole(cardId, viewer.user.id) === "viewer", return HTTP 403 before calling retryJudgePing.
  // modules/cli/lib/adapters/board-plans-router.ts -> buildMemberAnswerCheck:
  //   return false when cards.memberRole(cardId, claim.member) !== "owner" && !== "editor".
  ```
- **Left to implementer:** internal helper factoring for role checks and test double updates in `modules/chat/tests/`.
- **Verified paths and callers:**
  - `modules/live/lib/contract.ts`, `modules/live/web.ts` (`required edit` — add `card_members_updated` SSE frame)
  - `modules/board-http/lib/adapters/card-routes.ts` (`required edit` — broadcast `card_members_updated` on role change)
  - `modules/chat/lib/contract.ts` -> `ChatCardAccess` (`required edit`)
  - `modules/chat/lib/service.ts` -> `ChatService.postEntry`, `ChatService.retryWaiter` (`required edit`)
  - `modules/board-http/lib/adapters/chat-routes.ts` -> `retryWaiterReply` (`required edit` — real HTTP consumer enforcing `403` for viewer retry)
  - `modules/cli/lib/adapters/board-plans-router.ts` -> `buildMemberAnswerCheck` (`required edit` — real CLI/router consumer rejecting viewer chat answers)
- **Scope fence (Must NOT build):** Do not edit `modules/plans/` (Task 38) or build browser `/plan` routes (Task 41).
- **Tests, fixtures, commands, and blockers:** Blocked by `36-card-roles-and-role-route.md` (consumes `CardRole` and `CardService.memberRole`). New test `modules/chat/tests/viewer-no-waiter.test.ts` + HTTP retry test in `modules/board-http/tests/card-role-route.test.ts`.

## Acceptance criteria

- [ ] `R1` / `D107`: A `viewer` posting `"@waiter fix this"` saves the chat entry with `mentionsWaiter: false` and creates 0 mailbox rows; `retryWaiter`, HTTP `POST /v1/cards/:id/messages/:entryId/retry`, and `buildMemberAnswerCheck` all refuse `viewer` (`403` / `false`), while `PATCH /v1/cards/:id/members/:userId/role` broadcasts `card_members_updated` live.
  - Run: `pnpm exec vitest run modules/chat/tests/viewer-no-waiter.test.ts modules/board-http/tests/card-role-route.test.ts`
  - Test: `modules/chat/tests/viewer-no-waiter.test.ts` -> `viewer chat suppresses waiter ping, refuses retry, and is ignored by buildMemberAnswerCheck`; `modules/board-http/tests/card-role-route.test.ts` -> `broadcasts card_members_updated on role change`
  - Expected: 0 mailbox rows on viewer `@waiter`, HTTP `403` on viewer retry, `false` from `buildMemberAnswerCheck` for viewer, `card_members_updated` SSE received by card members on role change.
  - Fails when: Viewer `@waiter` writes a mailbox letter, viewer retry invokes `retryJudgePing`, `buildMemberAnswerCheck` returns `true` for a viewer, or `card_members_updated` is omitted.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any `ChatCardAccess` test double fails to compile or breaks lint/tests.

## Blocked by

- Local: `36-card-roles-and-role-route.md` (consumes `CardRole` and `CardService.memberRole`).
