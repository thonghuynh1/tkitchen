# Change-Impact Packet: D89 (Issue 33 Probe Mismatch)

Date: 2026-12-11
Origin: Issue 33 (`33-work-pauses-and-run-limits.md`), checkbox 1 probe (`GROUND-042` in `.scratch/waiter-board/grounding.md`)
Decision affected: **D89** (and interaction with map **D72**)

## 1. Summary

Issue 33 requires probing `LocalTerminalPiLauncher` before implementation and stopping to return to `/trek` if the session file's last assistant entry does not carry `stopReason: "error"` and `errorMessage` for both an unknown model and a logged-out provider.

The probe disproved that premise. Unknown model and logged-out provider do not write any session file in `LocalTerminalPiLauncher`, and interactive `pi` does not exit on logged-out or HTTP 401 errors.

## 2. Measured Probe Results (`GROUND-042`)

All runs used the real `LocalTerminalPiLauncher` visible interactive `pwsh` + `pi` wrapper in isolated temp directories (plus `pi -p` cross-checks to inspect stderr):

| Case | Setup | Interactive `LocalTerminalPiLauncher` behavior | `sessionDir` contents | `pi -p` cross-check |
| --- | --- | --- | --- | --- |
| Unknown model | `TKITCHEN_WORKER_MODEL=nosuch/model` | Exited after ~5 s | Empty (`[]`), no session file | Exit 1, stderr `Error: Model "nosuch/model" not found. Use --list-models to see available models.`, no session file |
| Logged-out provider | `openai/gpt-4o`, `OPENAI_API_KEY=""`, `openai` absent from `~/.pi/agent/auth.json` | Stayed open in the interactive TUI (still alive at 15 s until `taskkill`) | Empty (`[]`), no session file | Exit 1, stderr `No API key found for openai. Use /login to log into a provider via OAuth or API key.`, no session file |
| Invalid API key (401) | `openai/gpt-4o`, `OPENAI_API_KEY=sk-invalid-probe-key` | Stayed open in the interactive TUI (still alive at 15 s until `taskkill`) | Wrote `.jsonl` session file; last assistant entry had `stopReason: "error"` and `errorMessage: 'OpenAI API error (401): ...'` | N/A |

Two separate failure modes break the current D89 design:

1. **No session file on pre-turn failures.** Unknown model and logged-out provider fail before a session `.jsonl` file is created, so reading the session file yields `errorText: null`.
2. **Interactive TUI stays alive on auth/provider errors.** Logged-out provider and HTTP 401 leave `pi` running at the TUI prompt instead of exiting. Checking `errorText` only after process exit means the run would hang until the 2-hour limit instead of pausing the host after one failure.

## 3. Impact on Issues 33 and 34

### Issue 33 (`33-work-pauses-and-run-limits.md`)

- **Directly affected by D89:**
  - `LocalTerminalPiLauncher.startRun` pre-checks and `pwsh` wrapper script (`modules/dispatcher/lib/adapters/local-terminal-pi.ts`).
  - `RunLauncher.checkRun` contract and whether it reports `errorText` while `liveness === "running"` (`modules/dispatcher/lib/contract.ts`).
  - `Dispatcher.follow` handling of a running worker whose `checkRun` reports a setup error (must call `stopRun` and `finishRunAndPause` instead of waiting for process exit).
  - Acceptance test in `local-terminal-pi.test.ts` ("checkRun reads exit-code and the session file's errorMessage written by a real pwsh wrapper in a temp dir").
- **Unaffected by the probe mismatch (design still holds):**
  - `plan_schema` v5 (`work_pause`), `work-pause.ts`, `readNextWork` pause filter inside the claim transaction, and `finishRunAndPause` transaction (`modules/plans`).
  - `failure-kinds.ts` pattern classifier (`setup | other`).
  - Three failed runs in a row pausing a card, clean run resetting the streak, 30-minute note, and 2-hour `stopRun` limit (`modules/dispatcher`).
  - Owner-only `unpause` judge move (`D91`, `modules/judge` and `modules/plans`).

### Issue 34 (`34-agents-dst-and-model-conformance.md`)

- **Blocked by Issue 33:** `sim/agents-plan.sim.ts`, `sim/runner/agents-plan-runner.ts`, `sim/runner/agents-trace.ts`, and `agents-guard.mjs` conformance depend on `work_pause`, `RunLauncher.checkRun` / `stopRun`, and `finishRunAndPause`.
- **Model/sim alignment:** `agents-guard.mjs` already models both `launchRejected` (setup failure at launch) and `failSetup` (setup failure detected after launch). Moving unknown-model / logged-out detection to launch rejection and detecting 401/429/quota via in-run `checkRun` fits the existing `agents-guard.mjs` actions without changing `INV-032` or `PRG-007`.

## 4. Options for `/trek`

### Option A (Recommended): Pre-flight `startRun` check + in-run session-error inspection

- **Mechanism:**
  - Keep the visible interactive terminal without teeing (preserves map D72).
  - In `LocalTerminalPiLauncher.startRun`, before spawning the window: resolve `pi` (`Get-Command`), and when `spec.model` is set, run a fast pre-flight check (for example, checking that the model is resolvable in `pi --list-models` or Pi's model/auth registry) so missing `pi`, unknown model, and logged-out provider reject `startRun` immediately as a setup failure.
  - In `LocalTerminalPiLauncher.checkRun`, inspect the newest session `.jsonl`'s last assistant entry even while `liveness === "running"` (not only after exit), in addition to reading `<sessionDir>/exit-code` after exit.
  - In `Dispatcher.follow`, if a running worker reports a setup-classified `errorText` (such as 401, 429, or quota/billing), call `stopRun(handle)` to close the stalled TUI window and record the host pause via `finishRunAndPause`.
- **Tradeoffs:** Preserves D72, prevents opening broken terminal windows for unknown models or logged-out providers, and stops 401/429/quota TUI stalls on the next dispatcher round instead of waiting 2 hours. Requires verifying that the pre-flight check recognizes extension-registered providers (such as `claude-bridge-2`) without false negatives.

### Option B: Capture `stderr.log` in the `pwsh` wrapper + session `.jsonl` + TUI-alive timeout

- **Mechanism:** Keep stdout attached to the interactive console, redirect stderr (`2> <sessionDir>/stderr.log`), write `$LASTEXITCODE` to `<sessionDir>/exit-code`, and read `exit-code`, `stderr.log`, and the session `.jsonl` in `checkRun`. Add a shorter TUI-alive/no-progress timeout or in-run session check for logged-out and 401 stalls.
- **Tradeoffs:** Avoids a separate pre-flight command for unknown model, but does not solve the logged-out provider staying open in the TUI without extra timeout/heuristic logic, and stderr redirection under Windows `pwsh` risks interfering with TUI rendering or missing errors drawn into the TUI buffer.

### Option C: Launch workers with non-interactive `pi -p` (revises map D72)

- **Mechanism:** Run `pi -p` instead of interactive `pi` so unknown model, logged-out provider, and 401 all exit non-zero immediately with stderr captured to a log file.
- **Tradeoffs:** Simplest and most reliable failure detection (every failure exits cleanly with exit code 1 and stderr), but breaks map D72 by removing the human's ability to interact with a running worker terminal.

## 5. Recommendation

Adopt **Option A**. It keeps map D72 intact, satisfies `INV-032` and `PRG-007` for all three measured cases without waiting 2 hours on a stalled TUI, and maps cleanly onto `agents-guard.mjs` (`launchRejected` for pre-flight failures, `failSetup` + `stopRun` for in-run provider errors). Before locking Option A in `/trek`, run a 10-second check confirming whether `pi --list-models` lists extension-registered models like `claude-bridge-2` on this host.

## 6. Decision Recorded (2026-12-11)

- **User approved Option A** (2026-12-11, amending **D89** in `.scratch/waiter-board/ledger.md`).
- Confirmed on this host (`pi --list-models`, 2026-12-11): `pi --list-models` lists extension-registered models (`claude-bridge`, `claude-bridge-2`, `openai-codex`) and dynamically includes or excludes `openai/gpt-4o` based on `OPENAI_API_KEY` / `~/.pi/agent/auth.json`. Pre-flight in `LocalTerminalPiLauncher.startRun` checks `Get-Command pi` and `pi --list-models` when `spec.model` is set, rejecting missing `pi`, unknown model, or logged-out provider before spawning a window; `checkRun` reads the newest session `.jsonl` error entry while `liveness === "running"` as well as `<sessionDir>/exit-code` after exit; `Dispatcher.follow` calls `stopRun` and `finishRunAndPause` on in-run setup errors.
