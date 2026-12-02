# Slice 1 verification — Board and card chat

## Acceptance brief

**Before this slice:** `tkitchen board` served an empty page and `/v1/health`; nobody could sign in, and there were no cards, invites or chat.
**After this slice:** the host owner and invited friends sign in with GitHub, share cards by multi-use link, move them across Todo / Doing / Done and chat live in one-level threads with a `@waiter` picker. Removal, Close sharing and delete cut access at once, open streams included. Everything lives in `board.db`, and `kitchen.db` is never touched.
**Tier:** Tier 1. The slice wires a new web UI to new backend routes and adds user-visible mutations, so the proof drives the real `tkitchen board` CLI over HTTP/SSE and in two real browsers. Unit, DST and model checks support it.

```gherkin
Feature: Waiter board and live card chat

  # ⏸ INCONCLUSIVE — harness hard_pass (18/18 S1 checks); Jev: INCONCLUSIVE (supports, confidence 0.75 < 0.8)
  Scenario: Owner signs in and strangers cannot create cards
    Given `tkitchen board --port 0 --public-url https://board.example.test/` with owner id 42 and GitHub stood in at fetch
    When the owner (github:42) and stranger bob (github:99) each sign in through /v1/auth/github and the callback
    Then the owner's /v1/me says isOwner true and the owner creates Card 1 (201)
    And bob gets 403 on POST /v1/cards with no card row written, and his board is []
    And the redirect_uri, the code exchange and Secure/HttpOnly/SameSite=Lax cookies all use https://board.example.test

  # ✅ VERIFIED — harness hard_pass (S2 checks + browser drive); Jev: VERIFIED (supports 0.85)
  Scenario: Multi-use invite, individual removal, and Close sharing
    Given the owner created Card 1 and invite link T1
    When alice and charlie redeem T1, the owner removes alice, then clicks Close sharing
    Then alice gets 403, T1 returns 410 on replay, and charlie stays until Close sharing removes him too
    And a fresh T2 differs from T1 and lets alice back in; in the browser, alice's open board drops the card with a notice and the old link shows "This invite link is no longer valid"

  # ✅ VERIFIED (re-verify 4a9c21c) — harness hard_pass (journey 88/88, FB-1 probe + browser drive, FB-2 logout probe); Jev: VERIFIED (supports 0.92)
  Scenario: Live SSE chat, 1-level threads, reconnect catch-up, and instant revocation
    Given the owner, alice and charlie are members of Card 2 with GET /v1/stream open
    When they chat (reply to a reply, "hey @Waiter, check this", "alice@waiter.io"), alice disconnects and comes back, and the owner removes alice
    Then replies-to-replies attach to the top-level message and @waiter outside code sets mentionsWaiter=true while kitchen.db is never created
    And alice's ?after=8 returns exactly seq 9 and 10, and her stream gets card_removed and closes before the DELETE response; the next message never reaches her
    And in the browser, opening a card's chat after a live message arrived shows its whole history in seq order without a reload (FB-1)
    And signing out closes that session's streams before the logout response, and no later message reaches them (FB-2)

  # ⏸ INCONCLUSIVE — harness hard_pass (all archive checks); Jev: INCONCLUSIVE (low confidence 0.31)
  Scenario: Owner soft-deletes a card
    Given Card 1 with members and messages, and Card 3 with charlie's stream open
    When the owner deletes the card (and confirms in the browser)
    Then the row stays with archived_at set, no invite stays active, only the owner's member row remains, and charlie's stream gets card_removed and closes
    And every route answers 404 (invite 410), and the card vanishes live from alice's open board
```

- **Scenario 1 evidence:** `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` → `.verification-evidence/verify-tkitchen/indicate-slice-1/waiter-board-run3/` (checks.log, transcript.log); Jev `jev/S1-r2/jev.json`.
- **What this proves:** the sign-in flow, owner check and stranger lockout on the real CLI and store. **Does not prove:** real GitHub OAuth or the HTTPS tunnel (issue 06, HITL).
- **Scenario 2 evidence:** same journey (S2) + `browser-drive.log`, `browser-06…08*.png`; Jev `jev/S2/jev.json`.
- **What this proves:** invite, removal and Close sharing rules end to end, including the open browser. **Does not prove:** behavior after the host owner is changed (see Review).
- **Scenario 3 evidence:** journey (S3, restart) + `browser-03…05*.png`; re-verify at `4a9c21c`: `.verification-evidence/verify-tkitchen/reverify-slice-1-4a9c21c/` (`fb1-probe.log`, `reverify-fb1-alice-chat.png`, `fb2-probe.log`, `journey.log`); Jev `jev-S3/jev.json`. Pre-fix failures: `browser-11-chat-history-gap.png`, `probe-logout-stream.log`.
- **What this proves:** server streams, threads, catch-up API and revocation, and a web client that shows a complete thread and drops a signed-out stream. **Does not prove:** session *expiry* closing streams through a listed probe (covered by fix-session tests only).
- **Scenario 4 evidence:** journey (S2 archive, S3 Card 3) + `browser-09/10*.png`; Jev `jev/S4-r2/jev.json`.
- **What this proves:** soft-delete in store, HTTP, SSE and browser. **Does not prove:** a restore path (out of scope, D17).
- **Formal (issue 04):** re-verify at `4a9c21c`: model 370 states PASS; 2,000 seeds / 23,875 steps / 0 violations, every coverage counter > 0; 5/5 traces conform; anti-vacuity gate catches all 3 guard breaks and `DST_SEEDS=50` passes (FB-3 verified) → harness `hard_pass`; Jev on the DST claim still INCONCLUSIVE (0.35, from `f0d0db5`, not re-run).
- **Gate:** `npm run verify` passes in an LF worktree of `4a9c21c` (239 unit, 23 sim, build); web-e2e 0/10 failures (FB-4 verified). This checkout still fails `format:check` only because of `core.autocrlf=true`.
- **Proof limits:** GitHub is faked at fetch; Jev did not clear 0.8 confidence on Scenarios 1 and 4 or the DST claim, so those are harness-proven only; HITL issue 06 has not run.

### Review
- Spec — chat history gap after live frames, `src/app.tsx:164,201-211,238` → confirmed by browser probe → FB-1 queued
- Spec/State — stream outlives logout, `live-routes.ts:71`, `auth-routes.ts:108` → confirmed by HTTP probe → FB-2 queued
- Spec — DST misses SQLite and route wiring, `sim/runner/board-runner.ts:584,597,616` → confirmed by mutation probe → FB-3 queued
- Spec — D7 login not displayed in member list → confirmed in browser → FB-5 queued
- Standards — `node:crypto` in pure lib, `modules/identities/lib/service.ts:1,37-40` → FB-6 queued
- Standards — CONTEXT.md terms missing for card, invite, Close sharing, chat entry → FB-7 queued
- State — late `GET /v1/cards`/chat responses can bring a removed card back, `src/app.tsx:69,94-96` → not reproduced (needs a delayed response) → your call
- State — a network error leaves the composer or the New card dialog stuck busy, `card-chat-panel.tsx:92`, `app.tsx:245-248` → not reproduced → your call
- State — two board processes on one `board.db` race on invites and miss each other's revocations, `run.ts:151,162` → not a supported setup (D8: one board per host) → your call: residual, or ticket a single-process lock
- Spec — after the host owner changes, the old owner stays an unremovable member and the new owner's board is empty (`sqlite-store.ts:224,243`, `service.ts:61,133`); issue 02 says the owner sees all their cards, while the QA-accepted test expects an empty board → your call: which wins (recommend a ticket, since owner changes are rare)
- Fix diff (re-verify, `f0d0db5..4a9c21c`, regressions only) — reconnect and first open refetch the open card from `after=0` (`src/app.tsx:200`), not `?after=<lastSeq>` as D16 says; correct but heavier → your call: accept as an adjustment, or ticket
- Fix diff — export cursor decoder rejects malformed UTF-8 that `Buffer` mapped to U+FFFD, and may accept an overlong sequence (`modules/export/lib/export.ts:136`); valid cursors byte-compatible → your call (recommend residual)
- Fix diff — expiry and keepalive timers call SQLite outside the HTTP error handler, so a store throw could crash the server (`live-routes.ts:57,67`, suspected) → your call (recommend a proposed item)
- Fix diff — re-registering one handle under another session leaves a stale index entry (`hub.ts:55`), and an empty login is rejected by `cards/web.ts:67`; neither is reachable today → your call (recommend residual)
- Standards — New card is a hand-rolled modal, not the shadcn Dialog (`new-card-dialog.tsx:24-30`); AGENTS.md UI rule landed after it → your call
- Standards — duplicated `readJsonBody` (card-routes.ts:56, chat-routes.ts:60) and column/ID patterns repeated in `modules/cards/web.ts:5-10`, `modules/live/web.ts:14` → your call
- Spec — scope creep: the Work DAG prototype is statically imported by `src/main.tsx:4` (DEV-only render, but bundled) → your call

### Feedback status (re-verify 2026-12-01, `4a9c21c`)

FB-1 … FB-7 all `verified` on their listed probes; 0 reopened, 0 new items. See [feedback-slice-1.md](feedback-slice-1.md).

### Not covered by this slice
- `@waiter` becoming a Trigger in `kitchen.db` and the bot's reply → [02 — @waiter reaches the owner](wayfinder/02-waiter-reaches-the-owner.md), [03 — waiter reads and replies](wayfinder/03-waiter-reads-and-replies.md)
- Archive viewer / restore, notifications, cloud hosting, cross-host sync, work-laptop exposure → out of scope (slice promise)
- Real GitHub OAuth + Cloudflare tunnel → issue 06 (HITL, not yet run)

### Try it yourself
- `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` (needs `npm run build:web` once) → 88 PASS lines
- Two browsers: feature file `.verification-skills/verify-tkitchen/features/waiter-board.md`, drive 5
- Real: `npm run host` with `.env` set, per issue 06

---

## Target checkout

- `C:/Hackathon/tkitchen`, branch `feature/waiter-board` @ `f0d0db51077cddbfba4db1371f169abc446e97b1`; Base `3bc6f97e`; no uncommitted product changes. Indicate added only verification files (`.verification-skills/…`, `.scratch/waiter-board/{feedback,verification}-slice-1.md`, probes).
- The range also holds merges from `main` and the parked `prototype/work-dag` branch (`src/prototype/*`), which are outside this slice.
- Windows 11, Node 22+, `core.autocrlf=true`. The gate ran in a temporary LF worktree with a `node_modules` junction, since removed.

## Requirements → recipes → results

| Requirement | Recipe | Expected | Actual | Harness | Jev | Evidence |
|---|---|---|---|---|---|---|
| Issue 01 AC1–AC4 (D7, D12, D13, D15) | journey S1 + restart | all PASS | 18/18 + 5/5 | hard_pass | INCONCLUSIVE 0.75 | waiter-board-run3, jev/S1-r2 |
| Issue 02 AC1–AC2 (D5, D13, D14) | journey S2 + browser | all PASS | all PASS | hard_pass | VERIFIED 0.85 | run3, browser-drive.log, jev/S2 |
| Issue 02 AC3, issue 03 AC3 archive (D17, INV-004) | journey S2/S3 archive + browser | all PASS | all PASS | hard_pass | INCONCLUSIVE 0.31 | run3, jev/S4-r2 |
| Issue 03 AC1–AC4 (D9, D16, D18, PRG-001) server | journey S3 + restart | all PASS | all PASS | hard_pass | — (scenario failed in client) | run3 |
| Issue 05 AC2 / D16 client catch-up | chat-history-first-open probe; browser | full history | history hidden | hard_fail | skipped | browser-11, FB-1 |
| Credential end closes streams (D9 borrow) | logout probe | stream ends | stays open, leaks | hard_fail | skipped | probe-logout-stream.log, FB-2 |
| Issue 04 AC1–AC2 | DST 2,000 seeds; traces ×5; model | 0 violations; exit 0 | as expected | hard_pass | INCONCLUSIVE 0.35 | dst/report.md, jev/DST-r2 |
| Issue 04 AC3 anti-vacuity | gate-catches-guard-breaks.sh | every break caught | inv004-sqlite missed; 50-seed baseline fails | hard_fail | skipped | probe-fb3-gate.log, FB-3 |
| Issue 05 AC1 | `npm run typecheck && seams && build:web` (LF worktree) | exit 0 | exit 0 | hard_pass | not run separately | npm-verify-lf-worktree.log |
| Issue 05 AC2 | `web-e2e.test.ts` + Playwright drive | pass | pass, flaky 4/10 | hard_fail (flaky) | skipped | web-e2e-rerun-*.log, probe-fb4-10x.log, FB-4 |
| Issue 05 AC3 / all issues "gate passes" | `npm run verify` | exit 0 | exit 0 in LF worktree; CRLF checkout fails format | pass with env note | — | npm-verify*.log |
| `board.sh` journey | bash journey | PASS | BLOCKED: `curl.exe` blocked by group policy | no_evidence | skipped | board-sh-rerun.log; covered by journey S1 page/asset check |
| Issue 06 HITL | manual, two real GitHub accounts | — | not run | no_evidence | skipped | needs the user |

## Baseline failures

No slice-required check fails at Base. `modules/lock/tests/lock-file.test.ts > forced delayed takeover-recovery…` failed once under load and passed 5/5 alone; that file has not changed since before Base (load-timing flake, outside this slice).

## Record drift

- All six issue files still say `status: open` and most acceptance checkboxes are unchecked, though issues 01, 02, 03 and 05 carry QA passes. Issue 04 has no QA verdict. Close them when the slice closes.
- Adjustments: chat entries use `replyToId` inside the code (CONTEXT avoids "message"/"parent") while the wire keeps `parentId`; `/v1/me` adds `authenticated: true` (recorded under issue 01).
- No contradicted ledger decision found, apart from the owner-change question under Review.

## Environment findings (for /retro)

- `core.autocrlf=true` makes `npm run verify` fail on this checkout; a `.gitattributes` with `* text=auto eol=lf` would prevent it.
- `curl.exe` is blocked by group policy here, so `board.sh` cannot run.
