# Coverage Ledger — Slice 7 (The board runs a plan)

Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`
Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` (`Plan sha256: 3318c54f6e87ee9c77591e4168e8044bc1ddc03575b097c144aa11ad5167b9f4`)
Verification profile: `model+dst` (`Model sha256: fee1e6ba317caf7144e077f4d292b828dd30982f8459fcd39f7b62f2fd131369`)

## Base verification record
- `pnpm run check --all` in `tkitchen` at `79fa3cd11f227d20187a76afeb981ca8a31b13a3`: PASS (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `web`, `tests`, `sim`; `RESULT: PASS`).
- `es formal check-model .scratch/waiter-board/model/board-plan-ui.mjs --mutants .scratch/waiter-board/model/board-plan-ui-mutants.mjs`: PASS (700 states, 7/7 mutants killed).

## Obligation mapping

| Spec / Decision / Invariant | State | Owning Task | Falsifying AC |
| --- | --- | --- | --- |
| R1, D107 (3-role cards, default `editor`, owner dropdown route, viewer `moveCard` refusal) | covered by task 36 | `36-card-roles-and-role-route.md` | Owner backfill `'owner'`, invite default `'editor'`, `PATCH /members/:id/role` broadcasts `card_members_updated`, `viewer` `moveCard` returns `403` |
| R1, D107 (viewer chat `@waiter`, retry, and `buildMemberAnswerCheck` gates) | covered by task 37 | `37-viewer-chat-and-answer-gates.md` | Viewer `@waiter` saves `mentionsWaiter: false` with 0 mailbox letters; viewer retry returns `403`; `buildMemberAnswerCheck` returns `false` |
| R2, R8 (`INV-035`), D107 (core `422 human_required` + `actor_snapshot` + `plan_schema` v5→v6 + initial DST) | covered by task 38 | `38-core-human-required-and-actor-snapshot.md` | `agent`/`router`/`judge` refused with `human_required` (`422` in `tk-context.ts`); D92 `decide_escalation` preserved; `actor_snapshot` persisted; `sim/board-plan-ui.sim.ts` holds `INV-035` |
| R4, R5, R9 (`INV-036`), R10 (`INV-037`), `INV-031`, D108, D114 (pure domain `request_verify` + Reject comment + `latestDecisionRev` exclusion) | covered by task 39 | `39-verify-gate-and-reject-domain.md` | `request_verify` refused with open Qs; router `verify` gated on `verifyRequestedRev`; blocker-fix carry-forward; 3-check `escalationDue` (`INV-031`) exact; blank Reject refused; stale `rev` refused |
| R3, R4, R5, R10, D108, D110, D114 (SQLite persistence for `verify_requested_rev`/`plan_seq`/`previousRevision`/`pauses` + `MechanicalAdvancer`) | covered by task 40 | `40-verify-gate-sqlite-and-router.md` | `verify_requested_rev` survives SQLite reopen; `plan_seq` bumps on plan/work/card-pause/host-pause; `MechanicalAdvancer` skips verify mid-grill; existing sims pass |
| R3, R5, R9–R12 (`INV-035..INV-038`, `PRG-008`), D105, D108, D110, D111, D114 (browser `/plan*` routes + `plan_updated` SSE across all writers + `--trace --lock-hash`) | covered by task 41 | `41-browser-plan-routes-and-dst-trace.md` | `isCardPlanPath` matched before `isCardsPath`; `200`/`400`/`403`/`409`/`422` status codes; `plan_updated` fires from browser, `tkServer`, `PlanRouter`, `Dispatcher`; 300-seed DST + `--trace --lock-hash` exit 0 |
| R1, R6, R11 (`INV-038`), D105–D107, D111 (`modules/plans/web.ts`, Big Split Modal, Members dropdown, `CardWorkspacePlugin`, monotonic `planSeq`) | covered by task 42 | `42-plans-web-and-split-modal.md` | `shouldApplyPlanFetch` rejects older `planSeq`; Members dropdown updates role; `card_removed` closes modal; zero below-board `CardChatPanel` |
| R3–R6, D105, D106, D108, D110, D114 (`PlanWorkspacePlugin` right-pane UI) | covered by task 43 | `43-plan-workspace-plugin.md` | `planActionAvailability` gates `[Verify Plan]`/`[Approve]`/viewer; headless Chromium E2E proves clickable Q1, Verify Plan, Reject with comment, Approve, Hand over |
| R6, D109 (derived `needsYou` on `GET /v1/cards`, header filter toggle, card badges, Fabric & `verify:ui`) | covered by task 44 | `44-needs-you-filter-and-badges.md` | `needs-you-cards.test.ts` proves zero `workflow_state` column; `pnpm run verify:ui -- --no-screenshots` 0 violations; `fabric/apps/board.js` wire-compatible |
| R7, D112, D113 (D78 CLI seams, `plans-move.mjs` unblock, full browser E2E, full `pnpm run check --all`) | covered by task 45 | `45-real-board-seams-and-full-gate.md` | `TKITCHEN_JUDGE_SCRIPT` + `TKITCHEN_WORKER_LAUNCHER=headless` + `run.ts` wiring; `plans-move.mjs` 0 FAIL / 0 BLOCKED; full E2E + `pnpm run check --all` `RESULT: PASS` |
| Work DAG plugin (`06-card-shows-its-work-dag.md`) | deferred/out of scope | — | D113: mounts into `CardWorkspacePlugin` in follow-up slice |
| Playwright verification station (`17-playwright-verification-station.md`) | deferred/out of scope | — | D113: separate follow-up wayfinder ticket `17` |

Coverage gaps: None.
