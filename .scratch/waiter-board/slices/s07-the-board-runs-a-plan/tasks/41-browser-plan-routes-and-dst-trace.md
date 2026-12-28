---
repo: tkitchen
step: verify-gate-and-plan-actions
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D105, D108, D110, D111, D114]
status: ready-for-agent
blocked_by: [40-verify-gate-sqlite-and-router.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `verify-gate-and-plan-actions` (browser plan HTTP/SSE routes + full `board-plan-ui` DST & `--trace --lock-hash` conformance)
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Add browser HTTP plan endpoints (`GET /v1/cards/:cardId/plan`, `POST /v1/cards/:cardId/plan/act`), broadcast `plan_updated { cardId, planSeq }` on `/v1/stream` from every writer (`plan-routes`, `afterPlanWrite` / `tkServer`, `PlanRouter`, `JudgeRouter`, `Dispatcher`), and complete `sim/board-plan-ui.sim.ts` proving `INV-035..INV-038` and `PRG-008` with `--trace --lock-hash` conformance against `.scratch/waiter-board/model/board-plan-ui.mjs`. Covers `11-the-board-runs-a-plan/R3`, `R5`, `R9`, `R10`, `R11`, `R12`, `D105`, `D108`, `D110`, `D111`, `D114`, `INV-035..INV-038`, `PRG-008`.

## Decisions and invariants

- `D105`: `kitchen.db` is the single source of truth; Plan pane and Chat write the same store and push `plan_updated` live.
- `D110`: `GET /v1/cards/:cardId/plan` returns `PlanView` (`previousRevision`, `pauses`, `findings`, `planSeq`) plus caller `role` in one read.
- `D111`: `plan_updated { cardId, planSeq }` broadcasts on `/v1/stream` across all plan/work/pause commits.
- `INV-035`: Only human `owner` or `editor` mutates plan lifecycle or triggers `@waiter`; `viewer` and agents are refused (`403` / `422 human_required`).
- `INV-036`: Approve/Reject/Hand over with a stale `rev` or empty Reject comment changes nothing.
- `INV-037`: Fresh verifier never runs on a draft until `owner`/`editor` clicks `Verify Plan` with zero open questions.
- `INV-038`: Modal `planSeq` never rolls back on out-of-order fetches.
- `PRG-008`: Once `Verify Plan` is clicked on a settled draft, the plan can still reach `handed_over` (or reopen a question for the human).

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/live/lib/contract.ts & modules/live/web.ts:
  //   add "plan_updated" frame: { kind: "plan_updated"; cardId: string; planSeq: number }
  // modules/board-http/lib/contract.ts -> BoardServerOptions adds:
  //   planStore?: PlanStore | undefined;
  //   onPlanChanged?: ((cardId: CardId, planSeq: number) => void) | undefined;
  //   onPlanActed?: ((planId: PlanId) => void) | undefined;
  // modules/board-http/lib/adapters/plan-routes.ts (new):
  //   export function isCardPlanPath(pathname: string): boolean;
  //   export function routeCardPlan(...): Promise<void>;
  // modules/board-http/lib/adapters/server.ts:
  //   match isCardPlanPath BEFORE isCardsPath!
  //   GET /v1/cards/:cardId/plan (any card member; 401/403/404) -> 200 { ok: true, plan: PlanView | null, role: CardRole }
  //   POST /v1/cards/:cardId/plan/act (owner/editor only; 403 viewer/non-member; 404 no open plan):
  //     body: { kind: "answer" | "request_verify" | "approve" | "reject" | "hand_over" | "skip" | "close" | "decide_escalation" | "unpause", rev?, reason?, question?, answer?, decision? }
  //     -> 200 { ok: true, plan: PlanView } | 400 (blank reject reason) | 409 ({ kind: "stale", currentRev } or refused) | 422 ({ kind: "human_required" })
  // modules/cli/lib/adapters/board-plans.ts:
  //   invoke onPlanChanged from afterPlanWrite (tkServer.onWrite), PlanRouter, and Dispatcher (run/pause writes).
  // sim/board-plan-ui.sim.ts trace mapping:
  //   project code's planSeq -> model's planVersion in DST_TRACE_OUT for es formal check-model --trace.
  ```
- **Left to implementer:** internal request-body parser helpers and DST generator helper functions.
- **Verified paths and callers:**
  - `modules/live/lib/contract.ts`, `modules/live/web.ts` (`required edit`)
  - `modules/board-http/lib/contract.ts`, `modules/board-http/lib/adapters/plan-routes.ts` (new), `modules/board-http/lib/adapters/server.ts` (`required edit` — real HTTP router matching `isCardPlanPath` before `isCardsPath`)
  - `modules/cli/lib/adapters/board-plans.ts` (`required edit` — emit `onPlanChanged` on `tkServer`, `PlanRouter`, and `Dispatcher` writes)
  - `sim/board-plan-ui.sim.ts` (`required edit` — full `INV-035..INV-038` + `PRG-008` + negative control + trace export)
- **Scope fence (Must NOT build):** Do not build React split-modal components (Tasks 42–43) or `GET /v1/cards` `needsYou` enrichment (Task 44).
- **Tests, fixtures, commands, and blockers:** Blocked by `40-verify-gate-sqlite-and-router.md` (consumes persisted `verify_requested_rev`, `plan_seq`, and `PlanView`).

## Acceptance criteria

- [ ] `R3` / `R5` / `D105` / `D110` / `D111`: Real `startBoardServer` handles `GET /v1/cards/:cardId/plan` and `POST /v1/cards/:cardId/plan/act` before `isCardsPath`, enforcing `viewer` `403`, blank Reject `400`, open-question verify `409`, stale Approve `409 { kind: "stale", currentRev }`, and broadcasting `plan_updated { cardId, planSeq }` on browser actions, `tkServer` saves, and `Dispatcher` pauses.
  - Run: `pnpm exec vitest run modules/board-http/tests/plan-routes.test.ts`
  - Test: `modules/board-http/tests/plan-routes.test.ts` -> `serves single-read PlanView, enforces role/stale/comment guards, and broadcasts plan_updated across all writers`
  - Expected: All status codes (`200`, `400`, `403`, `409`, `422`) match contract; `plan_updated` SSE arrives with rising `planSeq` on browser act, `tkServer` save, and `Dispatcher` pause.
  - Fails when: `isCardsPath` swallows `/plan` routes, `viewer` mutates plan, or `tkServer`/`Dispatcher` writes omit `plan_updated`.
- [ ] `R9` / `R10` / `R11` / `R12` / `INV-035..INV-038` / `PRG-008`: `sim/board-plan-ui.sim.ts` passes 300-seed real-SQLite DST sweep (including broken-guard negative control) and exports a trace conforming to `.scratch/waiter-board/model/board-plan-ui.mjs` locked to its exact `Model sha256`.
  - Run: `DST_SEEDS=300 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl pnpm exec vitest run --config vitest.sim.config.ts sim/board-plan-ui.sim.ts && es formal check-model .scratch/waiter-board/model/board-plan-ui.mjs --trace .scratch/waiter-board/model/dst-trace-board-plan-ui.jsonl --lock-hash fee1e6ba317caf7144e077f4d292b828dd30982f8459fcd39f7b62f2fd131369`
  - Test: `sim/board-plan-ui.sim.ts` -> `board-plan-ui DST holds INV-035..INV-038 and PRG-008 on real SQLite`
  - Expected: `violations=0`, broken-guard negative control catches planted fault, `check-model --trace --lock-hash` exits 0.
  - Fails when: Any invariant fails, negative control misses a broken guard, or trace diverges from `board-plan-ui.mjs`.
- [ ] Repo Tier-1 check gate stays green.
  - Run: `pnpm run check`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `RESULT: PASS`.
  - Fails when: Any lint, seam, type, or test check fails.

## Blocked by

- Local: `40-verify-gate-sqlite-and-router.md` (consumes persisted `verify_requested_rev`, `plan_seq`, and `PlanView`).
