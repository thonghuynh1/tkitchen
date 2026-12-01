# Slice 1 feedback

Report: [Slice 1 verification](verification-slice-1.md) · Map: [map](map.md)

> Fix sessions change product code and tests only. Set `Status:` to exactly `fixed` or `ticketed`; never write **Verified**. A fix that needs a change to a formal model, its property or coverage hashes, a test's asserted behavior, a probe, an acceptance criterion, the contract, or the ledger goes back to indicate as a decision item instead of being made.

Probes live in `.scratch/waiter-board/evidence/slice-1-probes/` (tracked). Raw evidence: `.verification-evidence/verify-tkitchen/indicate-slice-1/`.

## FB-1 — Opening a card's chat hides its earlier history
- Status: verified
- Reopens: 0
- Source: code-review
- Finding: Spec #3 and State Bugs #2/#3. `src/app.tsx:164-166` caches live `message_created` frames for cards whose chat is not open; `src/app.tsx:238` then opens the chat with `?after=<max cached seq>`, and `src/app.tsx:201-211` catches up only the open card on reconnect and never after the first stream open. Confirmed in a real browser against the real CLI: Alice's board open, owner posts "live three" on Card H that already holds "history one" and "history two"; Alice opens Card H and sees only "live three" (`browser-11-chat-history-gap.png`); after a page reload all three show.
- Expected: Opening any card's chat shows that card's complete history in `seq` order with no gaps, whatever live frames arrived before: first open after live frames, reopen after a stream reconnect while another card was open, and frames missed between the first board/chat load and the first stream open.
- Re-verify probes:
  - `npx vitest run --config .scratch/waiter-board/evidence/slice-1-probes/vitest.probe.config.ts` → `chat-history-first-open.probe.test.ts` passes (today: fails, panel shows `Live thread (1)`).
  - Playwright drive, feature file `waiter-board.md` drive 5: owner posts 2 messages on a new card, Alice redeems the link and loads `/` without opening the chat, owner posts a third, Alice opens the chat → all 3 shown without reload.
- Must not break: `npx vitest run modules/board-http/tests/web-e2e.test.ts` (all 3 tests); `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` 88/88; no duplicate entries when a live frame and a catch-up return the same `seq`.
- Proof: `chat-history-first-open.probe.test.ts` fails at `f0d0db5` and passes after the fix.
- Scenario: 3 (Live SSE chat … reconnect catch-up)
- Worth fixing: Jev fix-now 1.00 (fix-now 1.00 / ticket-later 0.00 / accept-residual 0.00); user: fix now, 2026-12-01
- Triage: fix now per user; root cause confirmed in src/app.tsx (open used max cached live seq as `after`, reconnect catch-up only for the open card and only after an error).
- Fix: src/app.tsx — opening a card always fetches from seq 0 and every stream (re)open catches up the open card from seq 0; merge dedupes by entry id so no duplicates. Self-check: probe replica (path-adjusted copy in .verification-evidence/verify-tkitchen/fix-slice-1-eng/, originals untouched) fails at base per item and passes after (1 passed); web-e2e 3/3 across 10 runs; journey 88/88; npm run verify PASS.
- Verified: re-verify at 4a9c21c, 2026-12-01: probe chat-history-first-open 1 passed (failed at f0d0db5); Playwright drive 5 without reload showed history one → history two → live three, each once; web-e2e 0/10 failures; journey 88/88; Jev VERIFIED 0.92. Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/{fb1-probe.log,reverify-fb1-alice-chat.png,jev-S3/jev.json}
## FB-2 — A live stream outlives its signed-out session
- Status: verified
- Reopens: 0
- Source: code-review
- Finding: Spec #5 and State Bugs #1. `modules/board-http/lib/adapters/live-routes.ts:71` registers the stream by user only; `modules/board-http/lib/adapters/auth-routes.ts:108-110` deletes the session on logout but leaves its streams open, and `modules/live/lib/hub.ts:44-51` keeps writing to them. Probe against the real CLI: `{"logout":200,"post":201,"streamEndedAfterLogout":false,"leakedPostLogoutMessage":true}`.
- Expected: Ending a session closes every live stream opened with that session at once, before the logout response, and no frame reaches it afterwards. Streams of the same person's other, still-valid sessions stay open. (Session expiry: a stream must not outlive the session it was opened with.)
- Re-verify probes:
  - Start a board as in feature drive 5 (port 47831), then `read A O C < <(node .scratch/waiter-board/evidence/slice-1-probes/logout-probe-setup.mjs http://127.0.0.1:47831) && node .scratch/waiter-board/evidence/slice-1-probes/logout-closes-stream.probe.mjs http://127.0.0.1:47831 "$A" "$O" "$C"` → `PASS ending a session closes its streams`, exit 0 (today: FAIL, exit 1).
- Must not break: `npx vitest run modules/board-http/tests/live-chat.test.ts modules/live`; journey `waiter-board.mjs` 88/88 (owner's stream stays open after archive; removal/Close sharing/archive still close streams).
- Proof: `logout-closes-stream.probe.mjs` exits 1 at `f0d0db5` and 0 after the fix.
- Scenario: 3 (instant revocation); slice borrow note D9 (cookout ADR 0063)
- Worth fixing: Jev fix-now 1.00 (fix-now 1.00 / ticket-later 0.00 / accept-residual 0.00); user: fix now, 2026-12-01
- Triage: fix now per user; hub registered handles by user only, logout never touched the hub.
- Fix: modules/live contract+hub index handles by SessionId with closeSession(); live-routes registers with the request's session and re-validates it on keepalive (expiry); auth-routes logout closes that session's streams before responding; server wires live into routeAuth. New hub unit test: only the ended session's handles close. Self-check: unmodified logout probes against a worktree board (fb2-drive.mjs): {"logout":200,"post":201,"streamEndedAfterLogout":true,"leakedPostLogoutMessage":false} PASS exit 0 (was exit 1); live-chat + live suites pass; journey 88/88; npm run verify PASS.
  Repair round 1 (QA expiry fail at 3f301e4): IdentityService now notifies a session-ended listener when viewer() deletes an expired session (and on signOut); startBoardServer wires it to live.closeSession, and every stream write re-validates the session before writing. New board-HTTP test with a mutable clock and 1s TTL: /v1/me 401, stream closed within 300ms, hub count 0. QA's exact after-expiry.probe.test.ts passes (was: transport still open, 1 handle); logout probe still PASS exit 0; nine gate checks via run-check PASS. Evidence: .verification-evidence/verify-tkitchen/fix-slice-1-eng-r1/evidence.md
  Repair round 2 (QA idle-expiry fail at 1509b84): stream open now schedules a chunked expiry timer from IdentityService.sessionRemainingMs, so an idle stream closes at the session deadline with no request, frame, or keepalive. New distinct idle test (real clock, 1s TTL, closed within 1,500ms, hub 0); QA's exact idle-expiry and request-triggered probes both pass; logout probe still PASS; nine gate checks via run-check PASS. Evidence: .verification-evidence/verify-tkitchen/fix-slice-1-eng-r2/evidence.md
- Verified: re-verify at 4a9c21c, 2026-12-01: logout probe on the real CLI {"streamEndedAfterLogout":true,"leakedPostLogoutMessage":false} PASS exit 0 (exit 1 at f0d0db5); live-chat + live suites pass; journey 88/88; Jev VERIFIED 0.92. Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/{fb2-probe.log,fb2-mnb.log,journey.log}
## FB-3 — A broken archive guard slips past every repo check (DST runs on doubles)
- Status: verified
- Reopens: 0
- Source: indicate
- Finding: Issue 04 AC3 (anti-vacuity). The DST drives in-memory doubles and calls hub revocation itself (`sim/runner/board-runner.ts:584,597,616`), so it never exercises SQLite or HTTP wiring. Of three product-only breaks, two are caught by unit tests, but `inv004-sqlite.patch` (archive keeps non-owner member rows in `board.db`) passes the unit suite and 2,000 DST seeds. Also, `DST_SEEDS=50` (the command AC3 names) fails on unbroken code: its `serverRestartCatchUp` coverage counter is 0 at 50 seeds.
- Expected: Breaking any product guard behind INV-001..INV-004 (in services, SQLite stores, or HTTP route wiring) makes the repo's checks fail; the seed count AC3 names passes on unbroken code.
- Re-verify probes:
  - `bash .scratch/waiter-board/evidence/slice-1-probes/gate-catches-guard-breaks.sh` → `BASELINE unbroken code passes`, `CAUGHT` for all three patches, `BASELINE DST_SEEDS=50 passes`, exit 0 (today: `MISSED inv004-sqlite.patch`, `DST_SEEDS=50 fails`, exit 1).
- Must not break: `npm run verify` (in an LF checkout); `DST_SEEDS=2000 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts` 0 violations; trace conformance `cli.js .scratch/waiter-board/model/model.mjs --trace` exit 0. Do not weaken or remove the coverage assertion.
- Proof: `gate-catches-guard-breaks.sh` exits 1 at `f0d0db5` and 0 after the fix.
- Scenario: 4 (soft-delete), formal obligation (issue 04 AC3)
- Worth fixing: Jev fix-now 0.64, low confidence (fix-now 0.76 / ticket-later 0.23 / accept-residual 0.01); user: fix now, 2026-12-01
- Triage: fix now per user; the SQLite archive path had no member-row assertion after archive, and restart catch-up was unreachable within 50 seeds because the scheduler re-opened Alice's stream / exhausted the message cap first. Coverage assertion not weakened.
- Fix: modules/cards/tests archive test asserts listMemberIds == [owner] and no active invite after archive in the real SQLite store; sim/runner scheduler prioritises ownerPostMessage then aliceCatchUp after a restart (stream re-open suppressed meanwhile) and triggers restarts before the 2-message cap. Self-check: gate replica (path-adjusted, in evidence dir): BASELINE unbroken code passes; CAUGHT inv001-route, inv002-sqlite, inv004-sqlite; BASELINE DST_SEEDS=50 passes (serverRestartCatchUp=1). DST_SEEDS=2000 violations=0, all counters > 0; model + traces seeds 1/7/42/1234/99999 PASS; npm run verify PASS.
- Verified: re-verify at 4a9c21c, 2026-12-01: gate-catches-guard-breaks.sh exit 0: BASELINE passes, CAUGHT inv001-route / inv002-sqlite / inv004-sqlite, BASELINE DST_SEEDS=50 passes (exit 1 at f0d0db5). DST_SEEDS=2000 violations=0, all counters > 0; model 370 states PASS; traces 1/7/42/1234/99999 conform. Runner edit read: forced restart limited to before the 2-message cap, random restarts unchanged; no assertion weakened. Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/{fb3-gate.log,dst-2000.log,model.log,trace-*.log}
## FB-4 — The browser test "switching cards clears unsent drafts…" is flaky
- Status: verified
- Reopens: 0
- Source: indicate
- Finding: `modules/board-http/tests/web-e2e.test.ts:553-561` reopens "New card" with a JS click before the first create's dialog has closed (a live `card_created` shows Card A first), so "Card B" is typed into the old dialog and the card is titled "Card ACard B". Failed 2 of 5 runs, then 4 of 10 in the probe; it makes `npm run verify` fail at random.
- Expected: The checked-in browser tests pass on every run; a step that reopens a dialog waits for the previous one to close.
- Re-verify probes: `bash .scratch/waiter-board/evidence/slice-1-probes/web-e2e-10x.sh` → `web-e2e failures: 0/10`, exit 0 (today: 4/10).
- Must not break: the three tests keep asserting what they assert today (draft does not cross cards; idle invitee removable without refresh).
- Proof: `web-e2e-10x.sh` exits 1 at `f0d0db5` and 0 after the fix.
- Scenario: issue 05 AC3 (`npm run verify` passes)
- Worth fixing: Jev fix-now 0.98 (fix-now 0.99 / ticket-later 0.01 / accept-residual 0.00); user: fix now, 2026-12-01
- Triage: fix now per user; test reopened the dialog before the first create's dialog closed. Assertions unchanged.
- Fix: modules/board-http/tests/web-e2e.test.ts waits for `#new-card-title` to disappear after creating Card A before clicking New card again. Self-check: 10x replica run alone: web-e2e failures: 0/10 (per-run logs in evidence dir; an earlier 4/10 batch overlapped the FB-3 gate replica and was discarded as contention). npm run verify PASS.
- Verified: re-verify at 4a9c21c, 2026-12-01: web-e2e-10x.sh → web-e2e failures: 0/10 (4/10 at f0d0db5); test edit only adds a wait for the dialog to close, assertions unchanged. Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/fb4-10x.log
## FB-5 — The owner's member list shows `github:2` instead of the login
- Status: verified
- Reopens: 0
- Source: indicate
- Finding: Browser drive: the owner's Card 1 shows `Members (2) | github:2 | Remove`. `CardSummary` carries `memberIds` only (`modules/cards/lib/contract.ts:34-42`), so the client can name only members whose login it learned from chat.
- Expected: Wherever the board names a person (member lists, Remove buttons, chat authors), it shows their GitHub login (D7: "`login` is stored and displayed").
- Re-verify probes: Playwright drive 5: right after Alice joins and before she posts anything, the owner's member list shows `alice` (today: `github:2`).
- Must not break: the e2e selectors `[data-testid='member-github:2']` keep working; `UserId` stays the key.
- Proof: the drive above shows `github:2` at `f0d0db5` and `alice` after the fix.
- Scenario: 2 (owner removes Alice)
- Worth fixing: Jev ticket-later 0.62, low confidence (fix-now 0.25 / ticket-later 0.75 / accept-residual 0.00); user: fix now, 2026-12-01
- Triage: fixed (not ticketed): the item records the user's fix-now decision, which overrides Jev's ticket-later lean; member identity is already stored in users.login, so no new storage was needed.
- Fix: CardSummary gains members {id, login} across cards contract + SQLite store (LEFT JOIN users, id fallback when no users table) + sim store, CardService, modules/cards/web.ts parsing, src board-state/CardItem display; UserId stays the key and [data-testid='member-github:2'] selectors unchanged. Self-check: board-http cards test asserts members owner/alice/charlie with logins immediately after redeem (before any chat); web-e2e removal flow passes 10/10; journey 88/88; npm run verify PASS.
- Verified: re-verify at 4a9c21c, 2026-12-01: Playwright drive 5, right after Alice redeemed and before she posted, the owner member list reads "alice Remove" via [data-testid=member-github:2] (github:2 at f0d0db5). Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/reverify-fb5-owner-members.png
## FB-6 — The pure identities lib imports `node:crypto` for a comparison
- Status: verified
- Reopens: 0
- Source: code-review
- Finding: `modules/identities/lib/service.ts:1,37-40` uses `timingSafeEqual` and `Buffer` in `lib/`. `docs/MODULES.md` ("Pure lib"): `lib/` outside `lib/adapters/` imports no Node built-in except `node:crypto` *for deterministic hashing*.
- Expected: Module `lib/` code outside `lib/adapters/` uses `node:crypto` only for deterministic hashing and no other Node global (`Buffer`); constant-time comparison stays.
- Re-verify probes: `grep -nE "timingSafeEqual|Buffer\." modules/*/lib/*.ts` → no match outside `lib/adapters/` (today: `modules/identities/lib/service.ts`).
- Must not break: `npx vitest run modules/identities modules/board-http/tests/auth.test.ts`; CSRF state mismatch still 400 with no session (journey S1).
- Proof: the grep matches at `f0d0db5` and not after the fix.
- Scenario: none (standard)
- Worth fixing: Jev fix-now 0.35, low confidence (fix-now 0.57 / ticket-later 0.42 / accept-residual 0.01); user: fix now, 2026-12-01
- Triage: fix now per user; the item's grep also matched modules/export/lib/export.ts at HEAD, so the Expected (no Buffer in pure lib/) required fixing that file too.
- Fix: identities sameText is now a constant-time char-code comparison with no imports; export cursor codec is a pure UTF-8/base64url implementation with named constants (lint no-magic-numbers). Self-check: `grep -nE "timingSafeEqual|Buffer\." modules/*/lib/*.ts` -> no match (was identities + export); identities, board-http auth (CSRF state mismatch path covered there) and export tests pass; npm run verify PASS.
- Verified: re-verify at 4a9c21c, 2026-12-01: grep → no match (matched at f0d0db5); identities + auth tests pass; npm run verify PASS in LF worktree. Evidence: .verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/{fb6-grep.log,fb6-mnb.log,npm-verify-lf.log}
## FB-7 — CONTEXT.md lacks terms for the board's new concepts
- Status: verified
- Reopens: 0
- Source: code-review
- Finding: `docs/MODULES.md` ("Adding a module"): "Add a term to `CONTEXT.md` when it names a new concept." The slice added Board user and Host owner, but not card (board card), invite link, Close sharing, archive, or chat entry (`modules/cards/lib/contract.ts:24,44`, `modules/chat/lib/contract.ts:12`). The map already says a card is a **Thread** of kind `board:<card>`.
- Expected: Each concept a slice-1 module names has a `CONTEXT.md` term with its `_Avoid_` words, consistent with the map's "a card is a Thread of kind `board:<card>`".
- Re-verify probes: `grep -nE "^\*\*(Board card|Invite link|Close sharing|Chat entry)" CONTEXT.md` → 4 matches (today: 0).
- Must not break: `npm run lint` (the `design/context-terms` rule reads `_Avoid_` words).
- Proof: the grep returns 0 at `f0d0db5` and 4 after the fix.
- Scenario: none (standard)
- Worth fixing: Jev fix-now 0.30, low confidence (fix-now 0.53 / ticket-later 0.41 / accept-residual 0.06); user: fix in the indicate session, 2026-12-01
- Triage: implement now (user asked the indicate session to do it): add CONTEXT.md terms for the slice-1 concepts.
- Fix: CONTEXT.md, Waiter board section: Board card, Invite link, Close sharing, Archived card, Chat entry. Proof: probe grep returned 0 at f0d0db5, 4 after. `_Avoid_` words narrowed until `npm run lint` held (lock, task, ticket, issue and comment collide with existing code names). npm run lint PASS (159 diagnostics, none above baseline); lint:guard PASS; oxfmt --check CONTEXT.md (LF) PASS. Same pass also cleared lint in the indicate-added journey script (no comments, two scenario functions split, no executor returns); journey rerun 88/88. Log: .verification-evidence/verify-tkitchen/indicate-slice-1/fb7-check.log
- Verified: probe 4/4 terms; lint and format pass (fb7-check.log). Fixed and checked in the indicate session at the user request, 2026-12-01.
