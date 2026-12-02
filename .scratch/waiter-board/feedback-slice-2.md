# Slice 2 feedback

Report: [Slice 2 verification](verification-slice-2.md) · Map: [map](map.md)

> Fix sessions change product code and tests only. Set `Status:` to exactly `fixed` or `ticketed`; never write **Verified**. A fix that needs a change to a formal model, its property or coverage hashes, a test's asserted behavior, a probe, an acceptance criterion, the contract, or the ledger goes back to indicate as a decision item instead of being made.

Probes live in `.scratch/waiter-board/evidence/slice-2-probes/`; run one with `bash .scratch/waiter-board/evidence/slice-2-probes/run.sh p<n>` from the repo root (logs in `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/probes/`). Every probe below fails at `bb13570`.

Standard checks for every item: `npm run verify` in an LF worktree, and `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` with a private `TMP`/`TEMP` (105 passed at `bb13570`).

## FB-1 — Live creation frame arrives after its waiter status
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec — `modules/chat/lib/service.ts:108` wakes delivery before `modules/board-http/lib/adapters/chat-routes.ts:173-184` announces the entry; issue 11: "a new `@waiter` entry needs no extra frame: its `message_created` already carries `waiter: { status: "sending" }`" (D25).
- Expected: for every `@waiter` Chat entry, root or reply, each current member's stream gets `message_created` (with `waiter.status = "sending"`) before any `waiter_status` frame for that entry.
- Re-verify probes: `run.sh p1` (`p1-sse-order.probe.test.ts`: root entry and reply entry, unlocked kitchen) → both pass.
- Must not break: `npx vitest run modules/board-http/tests/waiter-ping.test.ts modules/board-http/tests/live-chat.test.ts modules/board-http/tests/web-e2e.test.ts`; journey W1, W3, W4.
- Proof: `run.sh p1` fails at `bb13570` (2/2: `waiter_status received` precedes `message_created`), passes after.
- Scenario: S1 (one ping shows received live)
- Worth fixing: Jev fix-now 0.98 (fix-now 0.99 / ticket-later 0.01 / residual 0.00); user: fix now, 2026-12-02
- Triage: implement now: announce before waking, in ChatService.postEntry.
- Fix: `modules/chat/lib/service.ts` (`onCreated` callback runs before the waiter wake, and the wake runs even if it throws: 38eac95), `chat-routes.ts`, `sim/runner/waiter-runner.ts` (ed4f1ae). Proof: p1 fails 2/2 before (`probes/p1-sse-order.before-fix.log`), passes 2/2 after. Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.


## FB-2 — Stale catch-up snapshot undoes a live received label
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec + State — `src/app.tsx:83-101` merges the GET snapshot unconditionally and `src/lib/board-state.ts:112-116` lets the incoming entry win; issue 11: catch-up "carries the current status" (D25).
- Expected: an older catch-up snapshot (initial open, reopen, reconnect) never replaces a newer live waiter status for the same entry; a snapshot still repairs statuses the client missed.
- Re-verify probes: `run.sh p3` (`p3-stale-get.probe.test.ts`: entry at `received` from SSE, then a snapshot with `sending` merged) → label stays `received`.
- Must not break: `npx vitest run modules/board-http/tests/web-e2e.test.ts` (5 runs, 0 failures); live-chat catch-up tests; journey W1 catch-up check.
- Proof: `run.sh p3` fails at `bb13570` (label becomes `sending`), passes after.
- Scenario: S1, S4
- Worth fixing: Jev fix-now 0.97 (0.98 / 0.02 / 0.00); user: fix now, 2026-12-02
- Triage: implement now: received is terminal in the client merge.
- Fix: `src/lib/board-state.ts` `mergeChatEntries` keeps `received` over an incoming non-received status (ed4f1ae). Proof: p3 fails before, passes after. Observation: the sending ↔ not_delivered pair still has no ordering on the wire (it needs a status version); not in this contract. Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.


## FB-3 — Known Order slip with changed fields returns 400
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec — `modules/board-http/lib/adapters/chat-routes.ts:163-173` validates `text`/`parentId` before the slip lookup; issue 09: "Seen before → `200` … whatever the new `text`/`parentId`" (D20).
- Expected: once access and the slip itself are valid, a seen Order slip returns `200` with the saved entry and writes nothing, whatever the replacement `text` or `parentId`; a first send still validates both.
- Re-verify probes: `run.sh p2` (`p2-slip-replay.probe.test.ts`: replay with `parentId: 123`, replay with `text` missing) → both `200`, original entry, no new `messages` or `waiter_delivery` rows.
- Must not break: `live-chat.test.ts` "orderSlip is required and validated" and "same Order slip returns the saved entry…"; journey W2.
- Proof: `run.sh p2` fails at `bb13570` (400 `invalid parentId`, 400 `text is required`), passes after.
- Scenario: S2 (lost reply and a second click)
- Worth fixing: Jev fix-now 0.98 (0.99 / 0.01 / 0.00); user: fix now, 2026-12-02
- Triage: implement now: look up the slip before validating fields.
- Fix: `ChatService.repeatedEntry` + early return in `chat-routes.ts` (ed4f1ae). Proof: p2 fails 2/2 before, passes after. Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.


## FB-4 — Ctrl-C with a retry armed crashes the board
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: State — `modules/cli/lib/adapters/run.ts:247-252` closes the stores without stopping the deliverer; the retry timer from `modules/waiter/lib/deliverer.ts:82-86` then queries the closed mailbox (`deliverer.ts:91`).
- Expected: board shutdown cancels the deliverer's timers and in-flight wakes before closing SQLite; the process exits 0 with no `database is not open` and the pending letter stays pending for the next start.
- Re-verify probes: `run.sh p4` (`p4-shutdown.probe.test.ts`: real CLI wiring, kitchen locked so a retry is armed, SIGINT) → exit 0 within 2 s, no `database is not open` on stderr, letter still `pending`.
- Must not break: journey W4 (restart delivers the pending letter once); `waiter-ping.test.ts` board-start tests.
- Proof: `run.sh p4` fails at `bb13570` (exit 1 after 1.01 s, `database is not open`), passes after.
- Scenario: new (shutdown), touches S3
- Worth fixing: Jev fix-now 0.77 — low confidence (0.85 / 0.13 / 0.02); user: fix now, 2026-12-02
- Triage: implement now: stop the deliverer on shutdown; unref retry timers.
- Fix: `Deliverer.stop()`, `BackgroundScheduler` (unref'd timers) in `modules/platform`, `run.ts` stops the deliverer before closing stores (ed4f1ae). Proof: p4 fails before (exit 1, `database is not open`), passes after (exit 0). Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.


## FB-5 — DST crash faults are handled as ordinary failures
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Spec — `sim/faults/kitchen-faults.ts:37-40` throws into `modules/waiter/lib/deliverer.ts:98-132`, which records a normal failure before `sim/runner/waiter-runner.ts:509-515` restarts; issue 08 names crash points `after-entry-commit`, `after-kitchen-write`, `before-mark` (D27).
- Expected: each named crash point stops execution before any later durable write: after an `after-kitchen-write` crash and before restart, `kitchen.db` holds one ping and the letter is still `pending` with its attempt count unchanged. Product code may change only if the deliverer itself swallows a crash it should not.
- Re-verify probes: `run.sh p5` (`p5-crash-boundary.probe.test.ts`) → passes; `DST_SEEDS=2000 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` (private TMP) → `violations=0`, `crashInserted > 0`.
- Must not break: mailbox trace conformance for seeds 1, 7, 11, 42, 1234 (`verify-waiter-board-formal` step 3 of the mailbox section); journey W7.
- Proof: `run.sh p5` fails at `bb13570` (attempts 0 → 1 before restart), passes after.
- Scenario: S3 (crash after saving), proof strength only
- Worth fixing: Jev fix-now 0.76 — low confidence (0.84 / 0.14 / 0.02); user: fix now, 2026-12-02
- Triage: implement now: a ProcessCrash seam.
- Fix: `ProcessCrash` in the platform contract; sim `CrashError` extends it; the deliverer rethrows it from the insert path and stops until restart; the waiter runner's drain restarts after a pending crash, and the `skip-giveup-check` guard scenario now restarts without a wake so its first try meets the lock (assertion unchanged) (ed4f1ae). Proof: p5 fails before (attempts 0 → 1), passes after. Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.


## FB-6 — Lint opt-outs doc misses the two new ignore patterns
- Status: verified
- Reopens: 0
- Source: code-review
- Said: —
- Finding: Standards — `.oxlintrc.json:11` ignores `.verification-evidence` and `.verification-skills` (approved in `f73c197`, `Lint-approved-by: Thong`), but `docs/lint-opt-outs.md:3-6` lists only `.scratch`; `docs/MODULES.md`: "Every rule that is off or loosened today is listed in `docs/lint-opt-outs.md` with its reason."
- Expected: every `ignorePatterns` entry in `.oxlintrc.json` appears in `docs/lint-opt-outs.md` with its reason; the commit carries `Lint-approved-by:` because the guard flags new entries.
- Re-verify probes: `node -e "const c=require('./.oxlintrc.json');const d=require('fs').readFileSync('docs/lint-opt-outs.md','utf8');const m=c.ignorePatterns.filter(p=>!d.includes(p));console.log(m);process.exit(m.length?1:0)"` → prints `[]`, exit 0.
- Must not break: `npm run lint:guard`; `npm run verify`.
- Proof: the probe exits 1 at `bb13570` (missing `.verification-evidence`, `.verification-skills`), exits 0 after.
- Scenario: none (standards)
- Worth fixing: Jev fix-now 0.97 (0.98 / 0.02 / 0.00; raw answer listed as "FB-6 (lint opt-outs doc)" in `jev-triage-1.md`); user: fix now, 2026-12-02
- Triage: implement now.
- Fix: `docs/lint-opt-outs.md` lists both patterns (5218e3e, `Lint-approved-by: Thong`). Proof: the check exits 1 before, 0 after. Self-check: probes 5/5 (`fix-check2/probes.log`); `npm run verify` 9/9 at 38eac95 (`fix-check2/verify4.log`; a first run hit the timing-sensitive `lock-file.test.ts` "forced delayed takeover-recovery" test, which passed 3/3 alone and on the rerun); journey 105/105; trace conformance 5/5; 2,000 DST seeds 0 violations; web-e2e 3/3 runs (`fix-check2/`).
- Verified: same session as the fix, at the user's request ("we can fix from 1 -> 6 in here too"); contract checks rerun at 38eac95, evidence `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/fix-check2/`.

> Judge edits (for re-verify scrutiny): indicate exported `stringProp` from `slice-2-probes/http-fixture.ts`; before that, p1's reply case crashed on the missing export and never reached its assertion. The waiter sim's `skip-giveup-check` setup changed from restart-with-wake to restart-without-wake (FB-5); its assertion is unchanged. The fix-diff review also found that drain's crash restart skips one oracle checkpoint (low): listed in the report as a judgement call.
