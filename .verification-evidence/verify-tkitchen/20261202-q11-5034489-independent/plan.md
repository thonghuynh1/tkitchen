# Issue 11 QA plan

- [x] Read Poteto Mode Principles. Use Prove It Works: run the Chromium composer and real CLI, not just inspect the diff.
- [x] Route through How and the two repository verification skills. The acceptance criteria, rather than an architecture walkthrough, define the output.
- [x] Verify the pinned revision and run the HTTP/SSE tests against their own SQLite fixture.
- [ ] Run the repo's real-composer Chromium E2E, the 300-seed waiter sweep with its missing-frame control, and the waiter-board CLI journey.
- [ ] Re-run or replay the aggregate gate in LF and replay the nine proven component checks. Run the non-mutating board formal checks.
- [ ] Compare the evidence to the issue. Update the registered issue file with the verdict and evidence path.

Throughput checkpoint: n/a, read-only investigation.

Claim: Each current member receives the persisted status of a ping live, Retry recovers it once, and the journey reports every required W check. Observables are the two browser labels, POST/GET/SSE data, SQLite event count, DST oracle and journey check IDs. The drop-failed-frame control is the negative test for the live status oracle.

The MyBusiness instructions about Azure feature databases and signed-in shells do not apply to tkitchen. The board recipe uses isolated SQLite files and fake GitHub OAuth. The two-browser test uses two isolated Chromium browser contexts with a real composer and an injected OAuth port. Playwright MCP, Spotlit and Jev drive tools are not advertised in this session; use the checked-in browser harness.
