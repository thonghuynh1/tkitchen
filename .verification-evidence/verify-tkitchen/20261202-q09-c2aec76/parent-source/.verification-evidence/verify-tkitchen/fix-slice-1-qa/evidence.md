verdict: fail
commit:3f301e4c30457c605f6183afaacb75e70d50002b

## Scope

Independent QA of FB-1 through FB-6. Baseline: `f0d0db51077cddbfba4db1371f169abc446e97b1`. Treatment: the pinned engineer worktree. Both were checked for unchanged tracked source. Node v22.22.1, Windows, headless Chromium, disposable SQLite stores, fake GitHub only at the OAuth boundary. Guard mutations ran in detached, disposable worktrees and were removed. No source or shared issue files were edited.

Poteto **Prove It Works** drove the choice to use the waiter-board verification recipe, actual browser behavior and real HTTP/SSE instead of treating the gate as product proof. The evidence below separates the defect-targeted runs from replayed gate records.

## Item verdicts

| Item | Verdict | Baseline and treatment evidence |
| --- | --- | --- |
| FB-1 | verdict: pass | The retargeted original browser probe failed on the baseline with `Live thread (1)` and missing `history one`; the same probe passed on treatment. See `before-fb1.log` and `after-fb1.log`. The three browser E2Es passed in all ten treatment runs; the real CLI board journey passed 88/88. Code review confirmed that first open and every stream open fetch history from `0`, with both paths merging by stable entry ID and sorting by `seq`. The targeted browser probe exercises first open after a live frame; the other reconnect cases were not separately forced in the browser. |
| FB-2 | verdict: fail | The original logout probe improved from an open stream receiving a post-logout message to EOF with no subsequent message, exit 1 → 0. See `before-fb2-logout-retry.log` and `after-fb2-logout-retry.log`. The live hub test passed and checks that closing a session does not close another session belonging to the same user. **Expiry still fails.** The expiry check advanced the board fixture clock past the session TTL. `/v1/me` returned 401, but the actual SSE transport stayed open and the hub still held one handle. See `after-fb2-expiry.log`. `modules/board-http/lib/adapters/live-routes.ts:50–74` checks validity on the 25-second keepalive, not at expiry or before a normal write. Close the session's streams at expiry and add the expiry case to the board HTTP tests. |
| FB-3 | verdict: pass | Baseline missed `inv004-sqlite.patch` even with the full non-browser module suite and 2,000 board seeds; its unmutated 50-seed run failed `serverRestartCatchUp` coverage. Treatment caught all three supplied product patches in the required test suites and passed at 50 seeds. The `inv004` test failed on the exact leftover non-owner row. See `before-fb3-focused.log`, `after-fb3-focused.log`, and their nested unit/DST logs. The original full guard batch hit neither a clean proof verdict nor a product conclusion because the worker's 300-second command timeout elapsed; the focused rerun used the same patches, the same three discriminating test files, and the full baseline module suite for the escaping patch. |
| FB-4 | verdict: pass | The unmodified 10× probe returned zero failures on both revisions on this host, so spontaneous baseline flakiness was not reproduced. A controlled rerun held back the first card's POST response by 600 ms while leaving SSE live. The baseline timed out waiting for Card B; treatment passed the same draft isolation and idle invitee removal assertions. See `before-fb4.log`, `after-fb4.log`, and `*-fb4-delayed.log`. The repo test differs only by an explicit wait for the prior dialog field to disappear. |
| FB-5 | verdict: pass | Two actual browser contexts verified the owner sees `Remove github:2` on the baseline and `Remove alice` after treatment, before Alice sends chat. The same stable `member-github:2` selector located the row both times. The three E2Es and CLI journey also exercised removal and invite/rejoin. See `before-fb5.log`, `after-fb5.log`, and `after-journey/checks.log`. |
| FB-6 | verdict: pass | The required static probe found five matches on baseline (identities and export) and none on treatment. The focused identities/auth tests passed. The real CLI journey recorded OAuth state mismatch HTTP 400 with no session written. The replacement comparison has no content-dependent early exit in source for fixed-length state strings; JavaScript runtime timing was not measured. See `*-fb6.log`, `after-focused.log`, and the S1 check in `after-journey/checks.log`. |

## Gate and formal checks

- `.tstack/checks.json`: all **9/9** command records replayed at the pinned treatment SHA. No `--fresh` on proven gate steps. See `gate-1-format.log` through `gate-9-build-web.log`.
- Focused live, cards, identities, and auth tests: **27/27**. All three browser E2Es passed in each of ten unmodified treatment runs. The real board CLI journey passed **88/88**.
- Formal model: **370 states**, 1,610 transitions, INV-001 through INV-004 and PRG-001 passed, **5/5 mutants killed**. The model covers one card, two members, two messages and two invite versions; it does not prove fairness or production route wiring.
- Treatment DST sweep: **2,000 seeds, zero violations**, and all seven coverage counters nonzero. Trace conformance passed for seeds **1, 7, 42, 1234, 99999**; repeat seed 42 traces had identical SHA-256. See `formal-model-mutants.log`, `formal-sweep.log`, `formal-trace-*.log`, and `formal-replay-hashes.log`.

## Rerun notes

`verify.ps1` and `followup.ps1` contain the commands and path adaptations for Windows. Their summaries are `results.log` (the last batch, ending `Batch complete.`, is the recorded run) and `followup-results.log`. Retargeted probes are evidence-only copies, not changes to the project probes. The `*-logout-retry` logs supersede the first logout launcher attempt, which failed before boot because Node on Windows requires a `file:///` URL for an absolute `--import`. The FB-2 expiry finding is independent of that launcher and passed setup in the project HTTP fixture.
