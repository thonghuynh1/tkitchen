verdict: fail
commit:50344896e622b09f7e40f851898625587a3bbc62

# Issue 11 independent QA

The live label and Retry passed the targeted checks. The issue still requires the real CLI journey to print PASS for W1 through W7. The journey exited 0 with 96 passed checks, but it does not run or report W4, W6 or W7.

## Blocking finding: incomplete journey

- [Journey coverage](journey-coverage.log) compares the required W1–W7 manifest with the actual PASS/FAIL lines in [checks.log](journey/checks.log). The journey emitted W1, W2, W3 and W5 only.
- `.verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs:732–758` restarts after pings already exist. It checks that persisted events survive, not W4's crash after accepting a POST followed by delivery of the pending letter exactly once. The call sequence at lines 883–893 runs no slice-1 upgrade (W6) or seeded DST and trace check (W7).
- The implemented W checks also leave holes. The W1 assertion at lines 789–794 says a stranger gets no frame but checks only the owner and Alice arrays. The W3 lock block at lines 824–840 holds the lock through give-up; it does not release a short lock and verify delivery without Retry. W5 at lines 859–875 checks empty git-reader output with board events present rather than comparing the same git history before and after a board ping.
- The standalone upgrade test passed, two HTTP tests showed delivery of pending letters on board start, and a standalone waiter DST sweep and trace passed. That evidence does not make the journey print or exercise the missing checks. Add the remaining scenarios and assert the whole manifest before reporting a green summary.

## Verified behavior and checks

| Check | Observed result | Evidence |
|---|---|---|
| POST and catch-up; current members only | 16/16 HTTP/SSE tests passed fresh. The named tests assert initial `sending`, catch-up `received`, `null` for a plain entry, ordered Retry frames, and no status frames for Bob or the removed member. | [Fresh run output replay](http-sse.log) |
| Real composer and Retry | The focused Chromium test passed. The owner used the real textarea and Send button. Two independently authenticated contexts showed `sending to waiter…`, then `not delivered` under an actual SQLite lock. Alice clicked `Retry waiter ping` after unlock; both showed `✓ received` without reload and the isolated kitchen had exactly one board event. The test rebuilt the web bundle, injected GitHub OAuth, and used real HTTP, SSE and SQLite. | [Browser run](browser.log), `modules/board-http/tests/web-e2e.test.ts:590–631` |
| Real CLI journey | 96 passed, 0 reported failures. W1 sends and catches up, W2 deduplicates, W3 shows `not_delivered → sending → received` on the same entry, and W5 emits no board ping in git readers. The incomplete manifest makes the exit code insufficient. | [CLI output](journey-run.log), [HTTP/SSE transcript](journey/transcript.log) |
| D25 waiter DST | 300/300 delivered and 0 violations; 15 give-ups, 15 Retry recoveries, and 75 crash-after-insert cases. The existing guard test caught `drop-failed-frame` specifically through D25 and asserted the sim temp root was empty. Seed 7 matched all 10 mailbox model trace steps. | [Sweep and negative control](waiter-dst.log), [Trace check](waiter-conformance-7.log) |
| Board formal checks | Model explored 370 states and killed 5/5 model mutants. The 2,000-seed board sweep found 0 violations and had nonzero coverage in every category. Conformance passed for seeds 1, 7, 42, 1234 and 99999; the two seed-42 JSONL SHA-256 values matched. The slice-1 product guard patch script was not run because it edits source files in a probe checkout. | [Model and mutants](board-mutants.log), [Sweep](board-dst.log), [Conformance exits](results.log), [Replay hashes](replay-hashes.log) |
| Repository gate | Invoked `npm run verify` through `run-check` in an LF checkout. It replayed the pinned passing aggregate as instructed. All nine component commands replayed without rerunning. The temporary LF checkout was removed, and the assigned source checkout stayed clean. | [Aggregate gate](verify.log), [LF check](lf.log), [Component exits](results.log) |

## Reproduction notes

Poteto Mode's Prove It Works principle led to using the real Chromium composer and the real tkitchen CLI rather than treating a green gate as proof. The repo browser harness routes local credential-free test personas and SQLite fixtures; Playwright MCP/Spotlit/Jev were not advertised in this session. `--fresh` was reserved for independent behavior probes, their negative control, and evidence tied to runtime-only seed/trace settings. It was not used to bypass any pinned gate proof. The issue 10 handoff described an earlier revision; this review tested its repaired descendant at the pinned issue 11 commit rather than carrying that earlier verdict forward.
