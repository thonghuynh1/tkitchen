# Issue 32 QA: Judge chat budget and gate

## Re-review at `51cb13e7c87787f9d1177a09fb5a365ff034a714`

**Verdict: pass.** Close issue 32. Issues 29 and 30 remain closed. QA changed no product source or live database.

| Criterion | Result | Evidence |
| --- | --- | --- |
| Chat window | Pass | The SQLite cases pass for the exact 1–240 skipped range, newest-row omission, oversized row, short chat, and three-plus-two ping split. |
| Gate and budget | Pass | The focused cases cover card and plan scope, expiry, archive, metering and page caps, untrusted wrappers, and the Pi tool allowlist. The independent lock probe still gets SQLite error 5 on the first write and rejects the stale grant after plan replacement. It commits no stale judgment, posts no reply, and queues no replacement work. The guard model kills 7/7 mutants, including the named unmetered-read mutant. |
| Summary durability | Pass | The 40k Pi adapter fixture retries once and saves the summary. Prompt-snapshot `upto_seq`, restart outbox replay, and compatibility with old rows pass. |
| Upgrade | Pass | The real v2 SQLite database gains the v3 fields and summary table and reopens with the summary intact. |
| DST seeds | Pass | 300 seeds, zero violations, two tests passed. All five crash points ran 50 times each, all 11 faults 30 times each, and all nine guard breaks were caught. |
| Gate | Pass | All 127 focused tests passed. The commit-pinned `pnpm check` replay reports `RESULT: PASS`. `modules/judge/lib/router.ts` has 796 lines; `modules/triggers/lib/adapters/store.ts` has 766. |
| Restart trace conformance | Pass | At `boardStarts`, the live SQLite projection now reports labels `["none","none"]`, no hold, and a failed interrupted session. The unchanged judge model accepts all nine restart steps. Deadline, failure, and happy traces also conform with 14, 11, and 16 steps. |

QA regenerated the four traces by calling the existing scenario functions in `sim/runner/judge-trace.ts` with Node, then ran the formal CLI on each file. This uses the same scenarios as the Vitest trace branch and avoids the separate shared Vitest reporter error documented below. This review did not verify a reporter fix. The previously failing `boardStarts` step is the same one that now passes; neither the scenario nor the model changed in the repair.

Receipts: trace generation `342523f0-0126-4762-bfc6-306b8c20645b`; restart conformance `75e4cad0-bd72-459f-a993-a16c7b1686f4`; SQLite lock probe `fd216cc7-4efb-479d-82bc-1f5f9e3cc735`; agents guard mutants `24089ac9-6784-446d-aa0e-7e088a36039b`; 300-seed sweep `5e6f8d4b-72e1-4f74-b23d-ad2ed6a022a4`; gate replay `51f33f7d-b7fb-4f78-bc44-1d72337ff50d`.

## Re-review at `bdfea4c45c79ecfa09df956ff4c5cf0408eccfb0`

**Verdict: fail.** The SQLite commit retry fix passes. The previously reported restart trace mismatch still reproduces, so issue 32 remains open. Issues 29 and 30 remain closed. No product source or live database changed during review.

| Criterion | Result | Evidence |
| --- | --- | --- |
| Chat window | Pass | Focused SQLite suite passes the exact skipped range, oversized row, short chat, ping split, and omitted newest row. |
| Gate and budget | Pass | The same independent SQLite backoff probe from the previous review gets real error 5 on the first write. After A is replaced with B, `checkDecide` refuses. The session ends `failed`, with no post result, saved plan, waiter reply, or B work. The new focused regression passes. The formal model kills the unmetered-read mutant and all six others. |
| Summary durability | Pass | Focused tests pass for the 40k Pi retry, prompt snapshot, restart outbox summary, and old rows without summaries. |
| Upgrade | Pass | The focused v2-to-v3 SQLite migration and reopen test passes. |
| DST seeds | Pass | 300 seeds, zero violations, two tests passed. Each of five crash points ran 50 times and each of 11 faults 30 times. |
| Gate | Pass | 127 focused tests passed on rerun with private `TMP` and `TEMP`. The first run failed in `order-slip.test.ts` with Windows `ENOTEMPTY` during cleanup. The commit-pinned full gate replay reports `RESULT: PASS`. `router.ts` is 794 lines and `store.ts` is 766. |
| Restart trace conformance | **Fail** | The judge model still rejects step 4, `boardStarts`: expected labels `["none","none"]`, got `["thinking","none"]`. The deadline, failure, and happy traces pass. |

For the trace check, QA called the existing SQLite-backed scenario functions in `sim/runner/judge-trace.ts` with Node and used `writeJudgeTraceJsonl` to emit the same scripted traces as the Vitest trace branch. This avoids the Vitest reporter error seen in the previous review without changing the scenario or model. The restart mismatch is identical to the one observed at `95d7cb5`; this repair did not introduce it. `restartAfterStop` captures `boardStarts` after invoking but before awaiting `router.start()`. Compare the actual recovery and label projection to the model's `boardStarts` transition before deciding whether the trace capture or recovery needs a change.

Receipts: focused rerun `7de4a992-1509-40cb-8a0b-c5721b6c3500`; locked-commit probe `40b562ec-a6ff-481f-a646-a1712bb4a59e`; agents guard mutants `e7e68d06-1e12-4c90-aa8c-f592af174888`; 300-seed sweep `9b3ffcd2-7107-4e1a-a118-ab822d17cb13`; gate replay `74aabdd4-9078-4414-847a-6e9c0b77f6cc`; trace generation `96ff7726-cb98-4cfd-8ca9-7bd04dba5616`; failed restart conformance `33c44955-037d-4e11-a0a5-02c0133a1d8c`.

## Re-review at `95d7cb51f04e5af4c3a55fac1ee77098e5039f55`

**Verdict: fail.** Leave issue 32 open. Issues 29 and 30 were already closed and remain closed. No product source or live database changed.

| Criterion | Result | Evidence |
| --- | --- | --- |
| Chat window | Pass | Real SQLite rows produce the exact 1–240 range in the 300-row fixture, truncate the 30k entry, and show all short chat. The oversized summary and five pings leave 40k for tools; the router processes the pings in groups of three and two. The newest-row regression shows a 5–5 omission and requires a summary while keeping `uptoSeq` at 4. |
| Gate and budget | **Fail** | Focused cases pass for card scope, expiry, archived cards, page caps, the shared meter, untrusted wrappers, schemas, and exactly three tools after Pi SDK extension binding. The named unmetered-read mutant is killed. Plan replacement before the first commit attempt is rejected, but replacement while SQLite commit is in backoff does not stop the retry from applying and posting a stale judgment. |
| Summary durability | Pass | The real Pi adapter with a scripted 40k session refuses a missing summary, opens exactly one retry, and persists that attempt's summary. `upto_seq` stays at the prompt snapshot when chat grows mid-turn. Restart replay persists one summary and handles old rows without summaries. |
| Upgrade | Pass | A real v2 `kitchen.db` upgrades to v3, adds `summary`, `summary_upto_seq`, `plan_id`, and `judge_summary`, and reopens with the saved summary. |
| DST seeds | Pass | 300 seeds, zero violations, two tests passed. Each of five crash points ran 50 times and each of 11 fault types ran 30 times. Receipt `4195b0b9-d92a-4979-897a-9ad6f3a813d2`. |
| Gate | Pass | 126 focused Judge, Chat, and Triggers tests passed. Replayed `pnpm check` at the reviewed commit with `RESULT: PASS`, receipt `a4090127-0e14-49cd-85f5-9b107c145605`. `modules/judge/lib/router.ts`: 797 lines. `modules/triggers/lib/adapters/store.ts`: 766 lines. |

### Finding: a stale grant commits after SQLite backoff

D87 requires the plan binding to be rechecked when `decide` commits. `modules/judge/lib/router.ts` checks the grant before calling `commitSession`. In `modules/judge/lib/judge-commit.ts`, the `applyAt` closure writes without checking the grant. `modules/judge/lib/label-projection.ts` calls that same closure again after waiting on a write error. The SQLite store's hold and deadline checks do not check the plan binding.

QA reproduced this with the real router and temporary `board.db` and `kitchen.db` files. The judge's store used the board adapter's 250 ms busy timeout and disabled internal busy retries. The virtual clock controlled the router's backoff.

1. Open plan A, post a waiter ping, and return a reply and `plan` move from a scripted judge. Confirm `checkDecide()` allows the decision while A is open. Hold a real `BEGIN IMMEDIATE` lock on a separate kitchen connection before returning.
2. Wait for `applyJudgment` to get SQLite error 5 (`database is locked`) and for the router to enter its 1,000 ms backoff. Confirm the session row is still `running`.
3. Release the lock. Close A and open B on the same card. The same `checkDecide()` now refuses with `the card's plan changed during this judge session`.
4. Advance the clock 1,000 ms. Expected: no committed judgment and no reply. Actual: `judge_session.status = applied`, `post_result = posted`, `plan_id` still A, and the waiter reply `Judged under plan A` appears in `board.db`. B has zero queued work. Receipt `c8aedf61-0c67-4109-894a-e898021e5ba3` records the failed assertion.

Recheck the grant on each commit attempt, including after backoff. A regression should assert no applied judgment, no waiter reply, and no plan work in this schedule.

The agents guard model passed with 1,332 states and killed all seven mutants, including the named INV-034 mutant. Receipt `c73793b3-0912-48af-83c1-12032ad57938`. The model and standard sweep do not cover this plan change during commit backoff.

### Separate trace conformance result

Used `--fresh` for the seed-42 trace command because the check recorder replays by command and would otherwise replay the 300-seed sweep without writing traces. Both Vitest cases passed and produced all four files. The shared trace reporter still returned exit 1 (`DST_TRACE_OUT received no trace`) because this suite writes files directly rather than registering a trace with the reporter. Receipt `5e75082b-8e78-4465-afbc-fd6fe9a27200`.

The judge model accepted the emitted deadline, failure, and happy-path traces (14, 11, and 16 steps). It rejected the restart trace at step 4 (`boardStarts`): expected labels `["none","none"]`, got `["thinking","none"]`. Receipt `6d46b8a4-111e-41e7-9d61-83ba505787ca`. This scripted trace mismatch is separate from the passing 300-seed sweep. QA did not establish whether the mismatch predates the repair.

## Original review

- Verdict: **fail**. Issue 32 remains open. Issues 29 and 30 are closed as requested; this review did not reopen or re-verify them.
- Reviewed commit: `15d909172da35566fd61c6ca4968a79b467a7519`.
- Environment: Windows, Node v26.3.0, pnpm 10.33.0, Vitest 5.1.2. The focused suites and probes used isolated SQLite stores; the sweep used private `TMP` and `TEMP`. No live kitchen database, Pi provider, or product source was changed.

## Results by acceptance criterion

| Criterion | Result | Evidence |
| --- | --- | --- |
| Chat window | **Fail** | The four cases in `chat-window.test.ts` pass, including the 3+2 ping split. The 300-entry fixture emits `messages 1–241 not shown`, not the specified 1–240; its regex accepts any end seq. A separate SQLite probe shows the newest row can be omitted with no skipped-range line or summary requirement. |
| Gate and budget (INV-033, INV-034) | **Fail** | Card-scoped reads and search, wrapping, schemas, expiry/archive refusal, the commit deadline, and the three-tool provider allowlist have passing focused coverage. Alternating real tool outputs reached 60,000 tokens as expected, and the named formal mutant was caught. But a session granted for plan A committed under replacement plan B and queued a planner there. This violates D87. |
| Summary durability | **Fail** | Prompt-snapshot `upto_seq`, post-crash summary replay, and no-summary compatibility pass in the named suites. `prompt.test.ts` checks the prompt cap, but does not itself run a 40k adapter. With a 40k Pi session fixture, the real adapter refuses a missing summary and then returns `no-decide`; the router never starts the promised retry. |
| Upgrade | **Pass** | `judge-upgrade.test.ts` opens a real v2 database, checks the three added columns and `judge_summary`, persists a summary, and reopens at v3 with the summary intact. |
| DST seeds | **Pass** | `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts`: 300 seeds, 0 violations, 2 tests passed. Five crash points ran 50 times each; 11 injected faults ran 30 times each. |
| Gate | **Pass** | `pnpm exec vitest run modules/judge modules/chat modules/triggers`: 123 passed. Fresh `pnpm run check` through the tstack check recorder: exit 0, `RESULT: PASS`. Committed line counts: `modules/judge/lib/router.ts` 796; `modules/triggers/lib/adapters/store.ts` 766. |

## Reproductions

1. **Chat window drops the newest row silently.** Use the SQLite fixture in `modules/judge/tests/router-world.ts`. Post four roughly 6k-token pings (seqs 1–4), then a roughly 30k-token non-ping with the prefix `LATEST_DECISION` (seq 5). Build the prompt with `realChatPort` and those four pings. The prompt spends 16,000 tokens on the pings and contains neither the newest row nor a skipped-range line. It reports `uptoSeq: 4` and `mustSummarize: false`. In `chat-window.ts`, `packNewest` stops when the 8k representation cannot fit the remaining 4k; `skippedRange` then ignores rows beyond `uptoSeq`. Keep the summary snapshot at the newest shown entry, but detect omissions independently.
2. **Decide follows a replacement plan.** Use the real `JudgeRouter`, a `SqlitePlanStore`, and a scripted model turn. Open plan A for the card and post a ping. During the turn, the owner closes A and opens B on the same card. The turn returns a reply and a `plan` move based on A. `checkDecide()` returns `null`; the actual `judge_session` row is applied and posted with B's ID, and B contains a new planner work row. `JudgeGate.check` never checks the granted plan, and `router.ts` reloads the current plan at commit. Reject a decision from a grant whose plan binding changed.
3. **Missing-summary retry does not reach the second Pi session.** Use the real `PiJudgeRunner`, the SQLite router fixture, and a session factory with a 40,000-token context. Seed 120 history rows of 3,500 characters and one ping. Have the first session always call `decide` with a valid reply but no summary, including after the generic nudge. Have a second session return a valid summary if started. The prompt requires a summary; both tool calls refuse it, only one session opens, `judge_summary` stays empty, and the ping ends `not_answered` with `waiter gave no answer`. `runWithSummary` only retries a successful result with an empty summary, but the Pi adapter rejects that result before it can reach the router. The existing retry test uses a scripted runner that returns the otherwise impossible successful result.

## Additional evidence

- The formal `agents-guard.mjs` model passed at 1,332 states. `agents-guard-mutants.mjs` killed 7/7 mutants, including the named INV-034 unmetered-read mutant. This is model evidence, not a substitute for a runtime budget check.
- In the SQLite budget probe, start with 20,000 tokens spent. Alternate actual `chat_read` and `chat_search` calls from `buildJudgeTools` over 25 roughly 4k-token entries. The production meter delivered 40,000 more tokens, each page at most 8,000, then returned `chat budget used up; decide with what you have`. In the same probe, replacing only the fixture grant's `meter.spend` with a no-op delivered 96,000 tool tokens without refusing.
- The outbox replay tests use real SQLite for the judgment and summary, but a test reply port and in-memory chat. They do not prove persistence of a replayed reply in the board database. The focused tool allowlist test binds the real Pi SDK to a local provider extension without prompting a live model.
- Local logs alongside this report: `issue-32-dst.log`, `issue-32-check.log`, `issue-32-guard-mutants.log`, `issue-32-chat-window.log`, `issue-32-plan-grant.log`, `issue-32-summary-retry.log`, and `issue-32-meter.log`. The full gate's tstack receipt is `4db3c604-cec9-4600-8bf9-70e9450e9377`.
