verdict: pass
commit:4a9c21cba82bdc7242ce085fcfea9f050c4fa5bc

## FB-2 re-review

The same independent idle-expiry probe that failed on `1509b8403ae11fd93b4109f364ae4d8babc1688c` passes on the pinned repair. Poteto's **Prove It Works** principle drove the choice to measure EOF on a real loopback HTTP connection, with no request or board event before expiry, rather than using an auth response or a timer inspection as proof.

| Check | Observation | Evidence |
| --- | --- | --- |
| Idle expiry | With a one-second session, the previous commit still had one open handle at 1,510 ms. The repair returned SSE EOF 999 ms after opening the stream, with zero handles before any subsequent request. `/v1/me` then returned 401. | `../fix-slice-1-qa-1509b84/idle-expiry.log`, `idle-expiry.log` |
| Session isolation | Two connections on the older session both reached EOF before another request. The same user's newer session retained its connection, and `/v1/me` returned 200 for it and 401 for the older session. | `session-isolation.log` |
| Request-triggered expiry | The original independent probe returned 401, observed EOF and found zero handles. | `prior-qa-expiry.log` |
| Logout | The real board CLI returned 200 and ended the logged-out session's stream; an ordinary later post returned 201 and did not reach the closed connection. | `logout.log` |

The repair is limited to identities session lifetime lookup, board HTTP stream scheduling, and its HTTP regression tests. The stream registers its deadline timer at open and clears it along with the keepalive during cleanup. The direct probe covers expiry without waiting for a request, a write or the next keepalive.

## Item verdicts

- FB-1: verdict: pass. Prior chat-history proof retained; the fresh board journey passed.
- FB-2: verdict: pass. Idle expiry, request-triggered expiry, logout, and same-user session isolation all passed.
- FB-3: verdict: pass. All three supplied product guard patches were caught and the 50-seed baseline passed.
- FB-4: verdict: pass. Prior browser-race proof retained; browser e2e code and test assertions are unchanged by the repair.
- FB-5: verdict: pass. Prior member-name proof retained; cards and presentation code are unchanged by the repair.
- FB-6: verdict: pass. The state comparison is unchanged; focused identities/auth checks and the board journey's state-mismatch/no-session check passed.

## Gate and formal checks

- All nine required `.tstack/checks.json` commands replayed at `4a9c21cba82bdc7242ce085fcfea9f050c4fa5bc`. No `--fresh` was used.
- Focused HTTP, live and identities tests passed 24/24; the real board CLI journey passed 88/88.
- The model passed 370 states and killed 5/5 mutants. The 2,000-seed DST sweep reported zero violations and all coverage counters nonzero. Traces conformed for seeds 1, 7, 42, 1234 and 99999; both seed-42 files had the same SHA-256. Idle expiry is covered by the direct HTTP probe, not the formal model.

`rereview.ps1` and `results.log` record the commands. Tests used disposable SQLite stores and fake OAuth; the temporary guard worktree was removed. No source files or issue records were edited, and no repair round was started. Prior proofs for unchanged items remain in `../fix-slice-1-qa/evidence.md`.
