---
repo: C:/Hackathon/tkitchen
step: failure-pauses
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D89, D91, D104]
status: closed
blocked_by: [29-waiter-opens-a-plan-and-role-guides]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `failure-pauses`
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

The dispatcher pauses the whole host after a setup failure, pauses a card after three failed runs in a row, notes long runs at 30 minutes and stops them at 2 hours; the owner's `@waiter retry` lifts the pause.

Covers `10-agents-plan-a-card/R11, R18, R22`, `INV-032`, `PRG-007`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D89**: rules live once in the dispatcher, for any runner. Setup failure (login, quota/billing, rate limit, unknown model, missing program; patterns from tstack `team-model-files.ts:414–435`), at launch or at exit → pause all workers on the host after that one run, 0 retries. Other failures → judge may request a replacement (D104: on the already-bound plan, no owner ping); three failed runs in a row on a card → pause that card while other cards keep starting; a clean run resets the count; 30 min → one note on the card; 2 h → process tree stopped, counted as a failure.
- **D91**: `unpause` judge move `{ kind: "unpause", to }`, legal only when the ping's chat-store author is the Host owner and a pause exists; replay lifts the pause and resets the count.
- The visible interactive terminal stays (map D72); output is **not** teed.

### Contracts

- `RunLauncher.checkRun(handle) → { liveness; exitCode: number | null; errorText: string | null }`; `RunLauncher.stopRun(handle): Promise<void>`.
- `DispatcherStore.finishRunAndPause(input: FinishRunInput & { pause: { scope: "host" | "card"; key; reason } | null })` in one transaction, called before any further claim.
- `plan_schema` v5: `work_pause (scope CHECK IN ('host','card'), key, reason, at, lifted_at, PRIMARY KEY (scope, key, at))`; failures in a row counted from the card's runs ended after the latest `lifted_at`.

### Today (grounded)

- `dispatcher.ts` → `claimAndLaunch` claims and recurses; `launch` catches a rejection and finishes the run `failed` with no classification (`:181–215`).
- `plan-work-rows.ts` → `readNextWork` takes the oldest requested row with no pause filter.
- `local-terminal-pi.ts` starts `pwsh` (not `pi`); a missing `pi` does not reject `startRun`; the wrapper's own stdout is captured, not the Pi terminal.
- Fakes to update: `modules/dispatcher/tests/fake-launcher.ts`, `modules/cli/tests/board-plans-wiring-helpers.ts:132`, `sim/doubles/sim-run-launcher.ts:24`, `sim/plans-move.sim.ts:127`; caller `dispatcher.ts:128` (`hasExited`).

### Required edits

- Probe first (checkbox 1): start two runs through the real `LocalTerminalPiLauncher` wrapper in a temp dir, one with `TKITCHEN_WORKER_MODEL=nosuch/model`, one with a logged-out provider's model; record in `grounding.md` where the error appears. Expected: the session file's last assistant entry carries `stopReason: "error"` and `errorMessage`. If not, stop and return to `/trek` with a change-impact packet for D89.
- Launcher: before spawning, resolve `pi` (`Get-Command`) and reject with a setup failure "pi not found" if missing; the `pwsh` script writes `$LASTEXITCODE` to `<sessionDir>/exit-code` after `pi` returns; `checkRun` reads `exitCode` from that file and `errorText` from the newest session file's last error entry; `stopRun` = `taskkill /PID <pid> /T /F`.
- `failure-kinds.ts` (new) classifies `errorText`/rejection into `setup | other`.
- Dispatcher: classify in `launch` (rejection) and in `follow`/`release` (exit); call `finishRunAndPause`; `follow` posts the 30-minute note once and stops at 2 hours.
- v5 upgrade + `work-pause.ts` (new); `readNextWork` excludes paused cards, returns nothing under a host pause, inside the claim transaction.
- `unpause` in `moves.ts`, `pi-judge.ts`, `check-moves-legality.ts`, replay in `plan-outbox.ts`.

## Acceptance criteria

- [x] Probe recorded
  - Run: the two wrapper runs above
  - Expected: `grounding.md` gains GROUND-042 naming the error location for both cases
  - Fails when: "Probe recorded" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Failure kinds
  - Test: `modules/dispatcher/tests/failure-kinds.test.ts` (new) → one sample line each for 401/not logged in, quota/billing, 429 rate limit, unknown model, `pi` not found → `setup`; a stack trace → `other`
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Failure kinds" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Pause rules (INV-032)
  - Test: `modules/dispatcher/tests/dispatcher.test.ts` → "setup failure at exit pauses host, nothing starts after", "launch rejection 'pi not found' pauses host before the next claim", "three failures on card A pause A, card B still starts", "clean run resets", "unpause clears pause and count"
  - Fails when: mutants "dispatcher starts runs on a paused card or host", "failures in a row never pause the card", "a setup failure at launch does not pause the host" (`agents-guard-mutants.mjs`) are reproduced
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [x] Run limits (PRG-007)
  - Test: same file with the timer scheduler → "30 min → one note", "2 h → stopRun called, counted as failure"; `local-terminal-pi.test.ts` → "checkRun reads exit-code and the session file's errorMessage written by a real pwsh wrapper in a temp dir"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Run limits (PRG-007)" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Atomic claim and pause
  - Test: `modules/plans/tests/work-runs-dispatch.test.ts` → "claim skips paused cards inside the claim transaction", "finishRunAndPause writes both or neither"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Atomic claim and pause" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Owner-only unpause
  - Test: `modules/judge/tests/moves.test.ts` → "unpause from a member's ping refused", "unpause with no pause refused"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Owner-only unpause" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Gate
  - Run: `pnpm exec vitest run modules/dispatcher modules/plans modules/judge && pnpm test:sim && pnpm run check`
  - Expected: all pass; `RESULT: PASS`
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## QA review

- **Verdict: pass** at `55e41e39bb13a97b0e3fba6e4331acfeb040641c`. The same owner decision lifted a newer host pause before the repair and left it active after the repair. A fresh owner decision still lifts it.
- All three real Pi probes, 307 focused tests, 40 simulation tests, and five plans-move trace seeds passed. The commit-pinned `pnpm run check` receipt replayed `RESULT: PASS`.
- Evidence: [QA33 re-review](../../../.verification-evidence/qa33-55e41e3/review.md).

## Blocked by

- Local: `29-waiter-opens-a-plan-and-role-guides.md` (produces the owner-id binding in `validateMoves` that `unpause` reuses; AC "unpause from a member's ping refused" fails without it)
