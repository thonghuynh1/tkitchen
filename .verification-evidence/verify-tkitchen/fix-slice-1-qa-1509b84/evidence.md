verdict: fail
commit:1509b8403ae11fd93b4109f364ae4d8babc1688c

## FB-2 re-review

The repair fixes the original `/v1/me` reproduction but does not meet the full FB-2 contract: “a stream must not outlive the session it was opened with.” Poteto's **Prove It Works** principle drove the use of a real HTTP stream with a real clock and no intervening request, rather than inferring expiry from a gate record or from a request that itself triggers cleanup.

| Check | Observation | Evidence |
| --- | --- | --- |
| Original expiry proof | The previous commit returned 401 from `/v1/me` and left one stream handle open. On this commit the same probe returns 401, observes stream EOF and finds zero handles. | `../fix-slice-1-qa/after-fb2-expiry.log`; `prior-qa-expiry.log` |
| Idle expiry | A valid one-second session opened an SSE connection. With no further requests or board traffic, the connection was still open after 1,510 ms and retained one handle. A subsequent `/v1/me` returned 401 and then the stream closed. | `idle-expiry.log`, `idle-expiry.probe.test.ts` |
| Logout | The real CLI probe reports logout 200, stream EOF, a subsequent post 201, and no message on the logged-out stream. | `logout.log` |

`modules/board-http/lib/adapters/server.ts` now wires session-end notification to SSE cleanup. `modules/identities/lib/service.ts` emits that notification when a viewer lookup detects expiry. `modules/board-http/lib/adapters/live-routes.ts` invokes that lookup before writes and on a 25-second keepalive. None of those steps closes an idle stream at the expiry deadline. This finding is about transport lifetime; it does not show that an expired stream received a post-expiry message on the repaired commit.

**Next:** Close the stream at its session expiry deadline without needing a request, a board event, or the next keepalive. Keep the idle, request-triggered, and logout cases distinct in coverage.

## Item verdicts and checks

- FB-1: verdict: pass. Prior chat-history verdict retained; board journey passes on the repair.
- FB-2: verdict: fail. The exact prior proof now passes; the idle-expiry contract still fails.
- FB-3: verdict: pass. The focused guard probe catches all three unchanged mutations; its 50-seed baseline passes.
- FB-4: verdict: pass. Prior browser-race verdict retained; repair did not change browser code or its tests.
- FB-5: verdict: pass. Prior member-name verdict retained; repair did not change the board member presentation or cards code.
- FB-6: verdict: pass. The pure-state comparison is unchanged; focused identities/auth tests and the S1 CSRF mismatch check pass.

The nine gate commands replayed successfully at the pinned commit; no `--fresh` was used. Focused HTTP, live, and identities tests passed 23/23. The real CLI board journey passed 88/88. The formal model passed 370 states and killed all five mutants, the 2,000-seed sweep reported zero violations with all coverage counters nonzero, traces for 1, 7, 42, 1234 and 99999 conformed, and the seed 42 replay hashes match. These formal results do not model idle session expiry.

`rereview.ps1` records the commands. QA used disposable local SQLite and fake OAuth; no tracked files or issue records changed and no repair was started. Prior unchanged-item proofs remain in `../fix-slice-1-qa/evidence.md`.
