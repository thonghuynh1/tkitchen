---
repo: F:/MyWork/tkitchen
slice: 5
parent_tickets: [09-plans-move-by-themselves]
covers_decisions: [D72, D75, D76, D77]
status: closed
blocked_by: [25-work-store-and-dispatcher-triggers, 26-loopback-tk-api-and-cli]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 5
- Plan: `.scratch/waiter-board/plans/09-plans-move-by-themselves.md` → Step 3 `dispatcher-and-runner`
- Originating ticket: `.scratch/waiter-board/wayfinder/09-plans-move-by-themselves.md#slice-5--plans-move-by-themselves`

## What to build

Create the new `modules/dispatcher` module with a swappable `RunLauncher` port, the `LocalTerminalPiLauncher` adapter (opening a visible `pwsh` terminal running interactive `pi` and tracking its OS PID), and the `Dispatcher` station (`startupSweep`, `round`: `follow → release → finish → start`, 1-minute fallback timer + immediate `wake()`, `MAX_RUNS = 3` default via `TKITCHEN_MAX_RUNS`, idempotent `"dispatcher"` Trigger emission). Extend `sim/plans-move.sim.ts` with `FakeRunLauncher` covering killed PIDs, concurrent rounds, and clean-slate restart.

Covers `09-plans-move-by-themselves/R2`, `R5`, `R7`, `R8 (INV-023)`, `R11 (INV-026)`, `R12 (PRG-005)`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D72**: One swappable port `RunLauncher { startRun(spec): Promise<{ handle: string }>; checkRun(handle: string): Promise<"running" | "exited"> }` (swappable to Herdr or Docker later without touching `Dispatcher`). `LocalTerminalPiLauncher` spawns a visible `pwsh` terminal window running a small host-side wrapper that sets `WORK_ID`, `TK_PLAN_ID`, `TK_URL`, and `TK_RUN_TOKEN`, launches interactive `pi --session-dir <dir> --tools <roleTools> "<prompt>"` (passing `--session <resumeFrom>` when present), and records the wrapper OS PID as `handle`. `checkRun(pid)` checks OS process liveness (`process.kill(pid, 0)`). Calling `tkitchen work finish` ends the run immediately without waiting for the window to close; PID dying before `work finish` is caught by `follow`, which marks the run `failed`, revokes its token, and frees holds.
- **D76**: Clean-slate startup (`Dispatcher.start()`): calls `failOrphanedRuns` so any pre-crash `starting`/`running` run is marked `failed`, token revoked, hold released, and `"dispatcher"` failure Trigger emitted before new runs start. Default `MAX_RUNS = 3` (parsed from `TKITCHEN_MAX_RUNS`, positive integer, fallback 3). Round runs `follow → release → finish → start` on a 1-minute timer and on immediate `wake()`, serialized against concurrent rounds inside the host and guarded by DB CAS across contenders.
- **D75**: `finish` writes one `"dispatcher"` Trigger (`runFinishedTriggerId(runId)`) into `KitchenStore` (`INSERT OR IGNORE`), marks `plan_run.trigger_emitted_at`, and calls `onTrigger()` to wake `PlanRouter`.
- **Global constraints**: Export `modules/dispatcher` from root `index.ts` and list it in `docs/MODULES.md`. Pure `lib/` imports no Node built-ins except `node:crypto`; `pwsh`/process spawning lives strictly in `modules/dispatcher/lib/adapters/`. Avoid `_Avoid_` words (`worker`, `result`, `event`, `handler`, `message`, `target`, `parent`, `sync`, `channel`).

### Files

- `modules/dispatcher/{index.ts,adapters.ts}`, `modules/dispatcher/lib/{contract.ts,dispatcher.ts}`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/dispatcher/tests/{dispatcher.test.ts,local-terminal-pi.test.ts}`.
- Root `index.ts`, `docs/MODULES.md`.
- `sim/plans-move.sim.ts` (extended with `FakeRunLauncher`).

## Acceptance criteria

- [ ] `Dispatcher.start()` runs clean-slate sweep: pre-crash `starting`/`running` runs become `failed`, tokens are revoked, holds are released, and `"dispatcher"` failure Triggers are emitted before starting new work (`INV-026`, `PRG-005`).
- [ ] Two overlapping `Dispatcher.round()` calls on 1 requested work row spawn exactly 1 run; total active runs never exceed `MAX_RUNS` (`INV-023`).
- [ ] Killing a running process before `tkitchen work finish` causes `follow` to mark the run `failed`, revoke its token, release its step hold, and emit exactly one `"dispatcher"` failure Trigger (`INV-026`, `INV-027`).
- [ ] `LocalTerminalPiLauncher` builds the `pwsh` + interactive `pi` launch arguments (`WORK_ID`, `TK_PLAN_ID`, `TK_URL`, `TK_RUN_TOKEN`, `--session-dir`, `--tools`, optional `--session`), returns the PID handle, and `checkRun` accurately detects live vs exited PIDs.
- [ ] `sim/plans-move.sim.ts` exercises `FakeRunLauncher` (clean finish, `--concern`, killed PID, concurrent rounds, host crash + restart) and holds `INV-023`, `INV-026`, `PRG-005`.
- [ ] `pnpm run check --job=lint`, `--job=types`, `--job=seams`, `--job=structure`, `--job=tests`, `--job=sim` exit 0.

## Status update (eng28, 2026-12-09)

Closed on independent QA pass: qa27 passed at `eb64cb34` (see `.scratch/waiter-board/handoff-eng28.md`). At eng28 HEAD the dispatcher DST re-ran clean (`DST_SEEDS=300`, `violations=0`, INV-023/INV-026/PRG-005 counters identical to the handoff) and the full test suite passed. Evidence: `C:/Hackathon/tkitchen/.verification-evidence/eng28/`.

## QA review

- Verdict: fail at `ec0515181aab234be93a9d283e8436542a66d500`.
- The detached Windows launcher exited without invoking the stand-in. The attached control invoked it with the expected arguments and environment.
- The DST calls `startupSweep()` directly before `start()` and does not require the killed fake PID to belong to an active run. The isolated startup, overlap/cap, and real PID follow probes passed.
- Evidence: `F:/MyWork/tkitchen/.verification-evidence/qa27/report.md`.

## QA re-review

- Verdict: pass at `eb64cb3402b4715cdf5a864c094c06fd7d66d268`. Supersedes the prior verdict.
- The repaired Windows launcher invoked the stand-in with native TTY input/output, correct argv and environment, and the actual wrapper PID.
- Independent DST seeds 42–45 passed; guard breaks exposed the missing sweep, blind PID follow, and excessive cap.
- Evidence: `F:/MyWork/tkitchen/.verification-evidence/qa27-rereview/report.md`.
