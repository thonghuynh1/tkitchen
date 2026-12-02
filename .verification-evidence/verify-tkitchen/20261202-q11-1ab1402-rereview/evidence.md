verdict: pass
commit:1ab1402eff29974b71fe035085f3a32bfe4ef1c7

# Issue 11 independent re-review

The acceptance criterion that failed at `5034489` now passes. The baseline journey reported 96 passes but emitted W1, W2, W3 and W5 only. The freshly executed real CLI journey at `1ab1402` reported 105 passes, zero failures, and a passing W1–W7 manifest. See [manifest comparison](journey-coverage.log), [check log](journey/checks.log), and [real CLI/HTTP/SSE/SQLite transcript](journey/transcript.log).

| Check | Observed result |
|---|---|
| W4 crash and restart | POST returned 201 with `sending` while the kitchen was locked. The journey checked the pending letter and zero events for its exact ID, stopped PID 47276, and started PID 14152. Catch-up reported `received`; the same deterministic ID had exactly one event. |
| W6 upgrade | The real CLI started on an isolated, downgraded slice-1 schema fixture. Both old messages stayed readable with null waiter state. A new ping returned 201 and produced one event and a delivered mailbox letter. |
| W7 waiter simulation | 300/300 seeds delivered with zero violations, 15 give-ups followed by successful retries, and 75 crash-after-insert cases. The two Vitest cases passed, including the D25 dropped-failed-frame negative control and temp-root cleanup assertions. The seed-11 trace matched all 10 mailbox model steps. |
| W1–W3 and W5 | Bob's open stream got no waiter frame, catch-up returned the persisted status, the Order slip returned the same entry, a short lock recovered without Retry, and a long lock followed by Retry produced `not_delivered → sending → received` and one event. Notices and export stdout were byte-for-byte unchanged by adding the board event in the isolated board-only world. |
| Browser and API regression | The fresh Chromium test used the real composer, showed the live status on two signed-in browser contexts, and recovered with Alice's Retry button without reload. It asserted exactly one board event. All 16 focused HTTP/SSE tests passed, including the current-member/removal and catch-up assertions. See [browser](browser.log) and [HTTP/SSE](http-sse.log). |
| Repository gate | `npm run verify` in LF and all nine component commands replayed their passing results at the pinned hash, without re-running the gates. See [aggregate gate](verify.log), [component exits](results.log), and [line endings](lf.log). |

Poteto Mode's Prove It Works principle led to rerunning the real CLI journey and the real Chromium composer rather than treating the author run or gate replay as behavior proof. `--fresh` was used only on those focused behavior commands and the HTTP/SSE regression checks to obtain independent logs on the pinned revision. The repair changes only the journey; W7 ran its waiter simulation in the journey. The Windows process-termination behavior and the constructed slice-1 schema fixture are the bounds of this run. The temporary LF checkout was removed, and no source files were edited.
