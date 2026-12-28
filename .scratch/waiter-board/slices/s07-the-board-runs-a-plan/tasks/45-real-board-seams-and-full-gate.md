---
repo: tkitchen
step: real-board-seams-and-e2e
slice: 7
parent_tickets: [11-the-board-runs-a-plan]
covers_decisions: [D112, D113]
status: ready-for-agent
blocked_by: [44-needs-you-filter-and-badges.md]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 7 (`11-the-board-runs-a-plan`)
- Plan: `.scratch/waiter-board/slices/s07-the-board-runs-a-plan/plan.md` → Step `real-board-seams-and-e2e`
- Originating ticket: `.scratch/waiter-board/wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan`
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`

## What to build

Wire `planStore` and `onPlanChanged` into `tkitchen board` (`modules/cli/lib/adapters/run.ts`), add the Slice 5 D78 offline test seams (`TKITCHEN_JUDGE_SCRIPT` checked before `TKITCHEN_JUDGE_MODEL` in `board-judge.ts`, and `TKITCHEN_WORKER_LAUNCHER=headless` + `TKITCHEN_WORKER_SCRIPT` via `headlessRunLauncher` in `board-plans.ts`), unblock all 4 previously `BLOCKED` CLI checks in `.verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs`, extend `modules/board-http/tests/web-e2e.test.ts` with the full `@waiter` → Answer → Verify Plan → Approve → Hand over browser journey, and pass the full `pnpm run check --all` gate. Covers `11-the-board-runs-a-plan/R7`, `D112`, `D113`.

## Decisions and invariants

- `D112`: Add D78 offline test seams (`TKITCHEN_JUDGE_SCRIPT` checked before `TKITCHEN_JUDGE_MODEL`, `TKITCHEN_WORKER_LAUNCHER=headless`, `planStore` wired into `startBoardServer`) and unblock `plans-move.mjs` so real `tkitchen board` CLI proves the full plan flow.
- `D113`: Keep Work DAG (`06`) and Playwright verification station (`17`) out of Slice 7 as follow-up plugins.

## Implementation map

- **Boundary contract:**
  ```ts
  // modules/cli/lib/adapters/board-judge.ts -> judgeRunnerFromEnv(env):
  //   Check env["TKITCHEN_JUDGE_SCRIPT"] BEFORE env["TKITCHEN_JUDGE_MODEL"]:
  //   when set, return a ScriptedJudgeRunner reading deterministic moves from that JSON file (offline, zero Pi SDK calls);
  //   when unset, preserve existing NotReadyJudgeRunner / PiJudgeRunner behavior verbatim.
  // modules/cli/lib/adapters/board-plans.ts -> resolveLauncher(options, env):
  //   when env["TKITCHEN_WORKER_LAUNCHER"] === "headless" and env["TKITCHEN_WORKER_SCRIPT"] is set,
  //   return headlessRunLauncher spawning process.execPath with runScript + TK_URL/TK_RUN_TOKEN/WORK_ID env (no visible pwsh window; avoid GLOSSARY _Avoid_ word "worker" in TS identifiers).
  // modules/cli/lib/adapters/run.ts:
  //   pass planStore, onPlanChanged (broadcasting plan_updated via live.broadcast), and onPlanActed (waking planRouter + dispatcher) into startBoardServer, and connect boardChat + planRuntime writes to onPlanChanged.
  // .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs:
  //   drive real tkitchen board subprocess with TKITCHEN_JUDGE_SCRIPT + TKITCHEN_WORKER_LAUNCHER=headless + /v1/cards/:id/plan/act so P1..P4 report 0 FAIL / 0 BLOCKED.
  ```
- **Left to implementer:** JSON script entry layout for deterministic judge turns and temporary fixture script structure used by the offline journey.
- **Verified paths and callers:**
  - `modules/cli/lib/adapters/board-judge.ts` -> `judgeRunnerFromEnv` (`required edit`)
  - `modules/cli/lib/adapters/board-plans.ts` -> `resolveLauncher`, `startBoardPlanRuntime` (`required edit`)
  - `modules/cli/lib/adapters/run.ts` -> `runBoard` (`required edit` — real production entrypoint wiring `planStore` + `onPlanChanged` into `startBoardServer`)
  - `modules/board-http/tests/web-e2e.test.ts` (`required edit` — full browser flow from `@waiter` through Answer, Verify Plan, Approve, Hand over, plus viewer restrictions)
  - `.verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` (`required edit` — remove the 4 `BLOCKED` stubs and exercise all 4 CLI paths)
- **Scope fence (Must NOT build):** Do not build Work DAG (`06`), automated card-level Playwright verification station (`17`), or touch `tkitchen notices`, `tkitchen export`, or `aiNho`.
- **Tests, fixtures, commands, and blockers:** Blocked by `44-needs-you-filter-and-badges.md` (consumes full Split Modal, derived `needsYou`, and `/v1/cards/:cardId/plan*` routes). Save a scannable E2E screenshot of the live board + Big Split Modal under `.verification-evidence/waiter-board/s07-e2e/`.

## Acceptance criteria

- [ ] `R7` / `D112`: `tkitchen board` boots with `TKITCHEN_JUDGE_SCRIPT` (even when `TKITCHEN_JUDGE_MODEL` is unset) and `TKITCHEN_WORKER_LAUNCHER=headless`, wires `planStore` + `onPlanChanged` into `startBoardServer`, and `.verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` runs end to end with 0 `FAIL` and 0 `BLOCKED` checks.
  - Run: `pnpm exec vitest run modules/cli/tests/board-plan-seams.test.ts && pnpm build:web && node .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs`
  - Test: `modules/cli/tests/board-plan-seams.test.ts` -> `wires scripted judge, headless run launcher, and planStore into tkitchen board`; `plans-move.mjs` -> `SUMMARY: 0 FAIL, 0 BLOCKED`
  - Expected: Real `tkitchen board` subprocess completes P1–P4 with 0 `FAIL` and 0 `BLOCKED`.
  - Fails when: `TKITCHEN_JUDGE_MODEL` unset still forces `NotReadyJudgeRunner` when `TKITCHEN_JUDGE_SCRIPT` is set, or any of P1–P4 remains `BLOCKED`.
- [ ] `R7`: Full browser E2E test runs `@waiter` → Answer Q1 → Verify Plan → Approve → Hand over inside the Big Split Modal, verifies viewer cannot trigger `@waiter` or Approve, and verifies `Needs you` badge updates live.
  - Run: `pnpm exec vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: `modules/board-http/tests/web-e2e.test.ts` -> `runs a full plan from @waiter to Hand over in the Big Split Modal`
  - Expected: All browser E2E assertions pass in headless Chromium.
  - Fails when: Any step in the browser flow fails, stalls, or allows a viewer to mutate plan state.
- [ ] Full repo Tier-2 quality gate (static checks, V8 coverage, and full deep DST sims including `sim/board-plan-ui.sim.ts`) passes cleanly on final `HEAD`.
  - Run: `pnpm run check --all`
  - Test: `scripts/check.ts` -> `RESULT: PASS`
  - Expected: `lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `web`, `tests`, and `sim` all report `PASS` with `RESULT: PASS`.
  - Fails when: Any test, sim, lint, seam, or coverage gate fails.

## Blocked by

- Local: `44-needs-you-filter-and-badges.md` (consumes full Split Modal, derived `needsYou`, and `/v1/cards/:cardId/plan*` routes).
