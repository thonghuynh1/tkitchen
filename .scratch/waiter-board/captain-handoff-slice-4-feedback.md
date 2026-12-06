# Captain handoff: waiter board slice 4 feedback fixes (FB-1 to FB-12)

Written 2026-12-06 by the slice 4 indicate session (issues 22–24, `modules/plans`). The user picked **fix now** for FB-1 to FB-11 ("all the feedback also look correct") and accepted D-3 as D70 → FB-12. D-1 → D71 (keep the router to-do gate, no code change). D-2 (model dead branch and mutant coverage) is already fixed in indicate.

## Workspace

- Repo `F:/MyWork/tkitchen`, branch `feature/waiter-board`, HEAD `4ba334b`. Slice Base `f8e0eff`. Uncommitted indicate files (`.scratch/waiter-board/` report, feedback, ledger D70/D71, probes, formal logs, model fixes in `model/plans.mjs`, `plans-mutants.mjs`, `waiter-board-mutants.mjs`; `.verification-skills/verify-waiter-board-formal/SKILL.md`) belong to the record: keep them, do not revert them.
- `mergeAuthorized: false`. `implementationAuthorized: false` until the user dispatches.
- Gate: `pnpm run check` → last line `RESULT: PASS`. Run gates one at a time: this Windows host gives false failures under load (EPERM on temp cleanup); rerun alone before calling a failure real.

## The work

The queue and each item's full contract (Expected, Re-verify probes, Must not break, Proof) are in `.scratch/waiter-board/feedback-slice-4.md`. Probes: `node .scratch/waiter-board/evidence/slice-4-probes/<probe>.ts` from the repo root (exit 0 = rule holds; each fails today). Each worker follows the **feedback-fix session** in pick-flow:

```text
pick-flow: fix feedback .scratch/waiter-board/feedback-slice-4.md
```

Suggested order (`concurrencyLimit: 1`; most items share `sqlite-plan-store.ts` or `check-moves.ts`):

| Order | FB | What | Main files | Proof (fails today) |
|---|---|---|---|---|
| 1 | FB-7 | Store open fails fast on a busy kitchen.db, keeps the file locked | `lib/adapters/sqlite-plan-store.ts` (constructor) | `p8.ts` |
| 2 | FB-5 | After-commit fault replays a committed write | `sqlite-plan-store.ts` (tx retry) | `p6.ts` |
| 3 | FB-6 | Step UPDATE lacks SQL version check | `sqlite-plan-store.ts:538` | `p9.ts` |
| 4 | FB-1 | Any agent can take over rework | `lib/step-moves.ts` | `p1.ts` |
| 5 | FB-4 | Stale draft credits a replaced answer | `lib/questions.ts`, `revisions.ts`, store | `p5.ts` |
| 6 | FB-12 | approve / reject / hand_over / validate carry the seen `rev` (D70) | `contract.ts`, `plan-moves.ts`, store, check-moves, tests, sim | `p10.ts` |
| 7 | FB-3 | isLegal ignores payload and version | `lib/check-moves.ts`, brain-agreement | `p3.ts` |
| 8 | FB-2 | checkMoves credits a verify request with a verdict (keep D71 gate) | `lib/check-moves.ts` | `p2a.ts` |
| 9 | FB-10 | DST races the two connections | `sim/runner/plans-runner.ts` | coverage counters in the item |
| 10 | FB-11 | Plans sim trace export, conformance with `plans.mjs` | `sim/runner/plans-runner.ts` | 5 seed traces in the item |
| 11 | FB-9 | CONTEXT.md plan words | `CONTEXT.md` | grep loop in the item |
| 12 | FB-8 | Remove the 230 baseline allowances for new files | all plans files, `lint/baseline.json` | `node -e` count in the item (230 → 0) |

FB-12 changes the contract, so it lands before FB-3 and FB-2, which rework `isLegal`/`checkMoves` on top of it. FB-8 goes last because it touches every file the others change.

## Rules for workers

- Change product code and tests only. Set `Status:` to exactly `fixed` (or `ticketed`) and fill **Triage** and **Fix** with each self-check result. Never write **Verified**; never edit probes, `.scratch/waiter-board/model/*`, `model-states.json`, acceptance criteria, the ledger, or the Expected/Probes/Must-not-break/Proof fields.
- A fix that needs one of those changes goes back as a `decision` item. If FB-12 changes the reachable states, report it as a decision: the fixture is re-exported in indicate.
- Run the feedback reference's **Fix-session self-check**: Proof fails before and passes after, probes pass, the shared Must-not-break list holds (`pnpm exec vitest run modules/plans`, `DST_SEEDS=300` plans sim, `pnpm run check`).

## When done

Report which items are `fixed` or `ticketed`. The user then says **re-verify** in the indicate session, which judges each fix on its contract.
