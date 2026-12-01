# Captain handoff: waiter board Slice 1 feedback fixes (FB-1 to FB-6)

Written 2026-12-01 by the Slice 1 indicate session. The user picked **fix now** for FB-1 to FB-6. FB-7 is already fixed and verified in the indicate session.

## Workspace

- Repo `C:/Hackathon/tkitchen`, branch `feature/waiter-board`, HEAD `f0d0db5`. Uncommitted indicate files (CONTEXT.md FB-7 terms, verification skill, probes, report, feedback) belong to the record: keep them, do not revert them.
- `mergeAuthorized: false`.
- Gate: `.tstack/checks.json` (`npm run verify` steps). This checkout has `core.autocrlf=true`, so `format:check` fails on every file changed since Base. Give workers an LF worktree (`git -c core.autocrlf=false worktree add …`) or fix the line endings first. Without that, every gate run is red for a reason unrelated to the fix.

## The work

The queue and the full contract for each item (Expected, Re-verify probes, Must not break, Proof) are in `.scratch/waiter-board/feedback-slice-1.md`. Each worker follows the **feedback-fix session** in pick-flow:

```text
pick-flow: fix feedback .scratch/waiter-board/feedback-slice-1.md
```

Suggested order (one worker each, `concurrencyLimit: 1`, all touch `src/app.tsx` or `board-http`):

| Order | FB | What | Main files | Proof (fails today) |
|---|---|---|---|---|
| 1 | FB-4 | Flaky browser test reopens the dialog too early | `modules/board-http/tests/web-e2e.test.ts` | `bash .scratch/waiter-board/evidence/slice-1-probes/web-e2e-10x.sh` (4/10 fail) |
| 2 | FB-2 | Stream outlives its signed-out session | `modules/live`, `modules/board-http/lib/adapters/{live,auth}-routes.ts` | `logout-closes-stream.probe.mjs` (exit 1) |
| 3 | FB-1 | Opening a card's chat hides earlier history | `src/app.tsx` | `npx vitest run --config .scratch/waiter-board/evidence/slice-1-probes/vitest.probe.config.ts` (fails) |
| 4 | FB-3 | Archive guard break escapes all checks; DST_SEEDS=50 baseline fails | `modules/cards/tests`, `sim/` | `bash …/gate-catches-guard-breaks.sh` (MISSED inv004-sqlite) |
| 5 | FB-6 | `node:crypto`/`Buffer` in pure identities lib | `modules/identities/lib/service.ts` | grep in the item |
| 6 | FB-5 | Member list shows `github:2`, not the login | cards contract, store, `web.ts`, board-http, `src/` | Playwright drive 5 (shows `github:2`) |

FB-4 goes first because it makes the gate red at random. FB-5 changes the `CardSummary` contract (Jev leaned toward a ticket at 0.62); keep it last so it lands on the other fixes.

## Rules for workers

- Change product code and tests only. Set `Status:` to exactly `fixed` (or `ticketed`), and fill **Triage** and **Fix** with each self-check result. Never write **Verified**, and never edit probes, models, acceptance criteria, the ledger, or the Expected/Probes/Must-not-break/Proof fields.
- A fix that needs one of those changes goes back as a `decision` item.
- Run the feedback reference's **Fix-session self-check**: Proof fails before and passes after, probes pass, Must-not-break holds, and the `.tstack/checks.json` gate passes.

## When done

Report to the user which items are `fixed` or `ticketed`. The user then says **re-verify** in the indicate session, which judges each fix on its contract.

## Tooling note

The global `tstack` command is a stale `npm link`: it points at `src/cli/tstack.ts`, which is now `app/cli.ts` in `C:/Hackathon/tstack`. Rerun `npm link` there if the CLI is needed.
