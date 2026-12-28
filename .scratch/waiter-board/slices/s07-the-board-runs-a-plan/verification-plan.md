PLAN READY
Plan sha256: 3318c54f6e87ee9c77591e4168e8044bc1ddc03575b097c144aa11ad5167b9f4

## Plan gate (round 1 — 2026-12-29)
Verdict: NEEDS FIXES (6 `❌ fact-fix` findings, 0 `❌ decision` findings; zero intent changes).

- **F-001** (`fact-fix`): `plan_schema` is already v5; `plan_decision` has SQLite `CHECK (kind IN (...))` requiring a v5 → v6 table rebuild to add `'request_verify'` and `actor_snapshot TEXT`. **Closed in rerun 1.**
- **F-002** (`fact-fix`): `plan-validation.ts -> latestDecisionRev` scans all `state.decisions`, so recording `request_verify` would break 3-blocked-check `escalationDue` (`INV-031`). **Closed in rerun 1.**
- **F-003** (`fact-fix`): R2 contradicted Step 1 and Slice 6 D92 (`judge` `onBehalfOfOwner: true` on `decide_escalation`). **Closed in rerun 1.**
- **F-004** (`fact-fix`): `plan_seq` + `plan_updated` SSE missed `tkServer` (`afterPlanWrite`) and `Dispatcher` (`finishRunAndPause`, host-wide pauses). **Closed in rerun 1.**
- **F-005** (`fact-fix`): `viewer` could bypass `INV-035` via `ChatService.retryWaiter`, `chat-routes.ts -> retryWaiterReply`, `board-plans-router.ts -> buildMemberAnswerCheck`, and `CardService.moveCard`. **Closed in rerun 1.**
- **F-006** (`fact-fix`): Missing seam/file/test entries (`modules/live/lib/contract.ts`, `modules/chat/lib/contract.ts`, `modules/plans/lib/questions.ts`, `revisions.ts`, `check-moves-legality.ts`, `modules/plans/web.ts`, `tk-context.ts`, `routing.ts`, `SimCardStore`, `owner` role backfill, `server.ts` route ordering, `src/tests/` Node Vitest paths, `web-e2e.test.ts` selector preservation, `TKITCHEN_JUDGE_SCRIPT` precedence, `GLOSSARY.md` copy alignment, and `local/context-terms` safe identifiers). **Closed in rerun 1.**

## Plan gate (rerun 1 — 2026-12-29)
Verdict: PLAN READY
Plan sha256: 3318c54f6e87ee9c77591e4168e8044bc1ddc03575b097c144aa11ad5167b9f4
Model sha256: fee1e6ba317caf7144e077f4d292b828dd30982f8459fcd39f7b62f2fd131369

All 6 prior `❌ fact-fix` findings and all 6 `⚠️` advisories verified closed with zero regressions and zero intent changes. Ready to cut tasks.
