# Slice 2 verification — Waiter ping reaches the kitchen

## Acceptance brief

**Before this slice:** `@waiter` in a card's chat was only a flag on the message; nothing reached the host's kitchen.
**After this slice:** a `@waiter` message becomes exactly one Waiter ping in the host's `kitchen.db` (`source: board`, Thread `board:<card>`), even if `tkitchen serve` is not running, the board crashes, or `kitchen.db` is busy. Members see `sending to waiter…` → `✓ received` live, or `not delivered` with a Retry button. `tkitchen notices` and `tkitchen export` print the same output as before.
**Tier:** Tier 1 — the slice adds a user-visible flow from the browser through `board.db` to `kitchen.db`; proven with the real CLI, real SQLite, real routes and a real Chromium composer.

```gherkin
Feature: Waiter ping reaches the host's kitchen

  # ⏸ HARNESS PASS at 38eac95 (FB-1, FB-2 fixed and verified) — Jev: INCONCLUSIVE (0.44, `jev/S1-r3`)
  Scenario: A ping becomes one Waiter ping and shows received
    Given the owner and Alice are members of a card, stranger Bob is not, and tkitchen serve is not running
    When the owner posts "@waiter can you look at this?" with an Order slip
    Then kitchen.db holds exactly one event with source board, Thread board:<card>, actor github:42
    And Alice's stream gets waiter_status "received", Bob's gets nothing, and catch-up shows "received"

  # ✅ VERIFIED — harness pass; Jev: VERIFIED (0.88)
  Scenario: A lost reply and a second click make one message
    Given the owner posted with Order slip S
    When the same POST with slip S is sent again
    Then it returns 200 with the first entry, and there is one Chat entry and one Waiter ping

  # ✅ VERIFIED — harness pass; Jev: VERIFIED (0.89)
  Scenario: The board crashes right after saving the ping
    Given kitchen.db is locked, so the post is saved with a pending letter
    When the board process is killed and started again after the lock frees
    Then kitchen.db holds exactly one Waiter ping for it

  # ⏸ HARNESS PASS — Jev: INCONCLUSIVE (0.77)
  Scenario: kitchen.db stays locked
    Given a write lock is held on kitchen.db past the five tries (~15 s)
    When the board gives up on the ping
    Then members get "not_delivered" and kitchen.db holds no ping for it
    And after the lock frees, a member's Retry returns 202 with frames sending → received and one ping; a short lock delivers without Retry; Retry on a delivered ping is 409

  # ✅ VERIFIED — harness pass; Jev: VERIFIED (0.95)
  Scenario: Git readers stay git-only
    Given kitchen.db holds one git Trigger from a round
    When a @waiter post adds one Waiter ping
    Then notices history (709 B) and export (628 B) print byte-identical output before and after

  # ✅ VERIFIED — harness pass; Jev: VERIFIED (0.99)
  Scenario: The slice-1 board keeps its chat
    Given a board.db downgraded to the slice-1 shape with "old plain note" and "@waiter old ping"
    When tkitchen board starts on it
    Then both old messages are readable, and a new @waiter post returns 201 and adds one ping
```

- **S1 evidence:** journey W1 3/3, `waiter-ping.test.ts`, `live-chat.test.ts`, web-e2e "waiter status label updates live and Retry recovers" 5/5 runs → `.verification-evidence/verify-tkitchen/indicate-s2-isolated-waiter-board/checks.log`, `jev/S1-r2/jev.json`.
  - **Proves:** one ping per post, with no `serve` running; members get the live frame and strangers don't.
  - **Does not prove:** Jev did not clear the combined claim, even with probes p1 and p3 failing before the fix and passing after. FB-1 (frame order) and FB-2 (stale catch-up) are fixed and verified at `38eac95`. The sending ↔ not_delivered pair still has no ordering on the wire.
- **S2 evidence:** journey W2, `live-chat.test.ts` "same Order slip returns the saved entry…" → `jev/S2/jev.json`.
  - **Does not prove:** W2 checks a missing slip, not a malformed one. A replay with changed or invalid fields now returns the saved entry (FB-3, verified at `38eac95`).
- **S3 evidence:** journey W4 (real process kill and restart), 2,000 DST seeds with `crashInserted=500` → `jev/S3/jev.json`, `formal/`.
  - **Does not prove:** the before-mark and after-entry-commit crash points have no probe of their own. After-kitchen-write now stops at the boundary (FB-5), and Ctrl-C with a retry armed exits 0 (FB-4). Both verified at `38eac95`.
- **S4 evidence:** journey W3 4/4 with a real write lock; issue-10 QA measured the fifth failure at 15.126 s → `jev/S4-r2/jev.json`.
  - **Does not prove:** Jev wants clearer timing evidence; the 15 s figure comes from issue-10 QA, not from this run.
- **S5 evidence:** `node .scratch/waiter-board/evidence/slice-2-probes/p7-git-only-cli.mjs` (sha256 notices `4172b791…9621`, export `d2edefd3…35fa6`, same before and after) → `p7/`, `jev/S5-r2/jev.json`.
  - **Does not prove:** the export with `--after` cursors; the run used none.
- **S6 evidence:** journey W6 3/3, `modules/chat/tests/upgrade.test.ts` → `jev/S6/jev.json`.
  - **Does not prove:** the real home-PC `board.db`; the run used a fixture downgraded to the slice-1 shape.

### Review
- Spec — SSE `received` before `message_created`, `service.ts:108` / `chat-routes.ts:173` → FB-1 verified (`ed4f1ae`, `38eac95`)
- Spec/State — stale GET overwrites live status, `src/app.tsx:83-101`, `board-state.ts:112` → FB-2 verified
- Spec — known Order slip with changed fields → 400, `chat-routes.ts:163-173` → FB-3 verified
- State — retry timer wakes a closed mailbox on shutdown, `run.ts:247-252` → FB-4 verified
- Spec — DST crash faults recorded as ordinary failures, `kitchen-faults.ts:37-40` → FB-5 verified
- Standards — `docs/lint-opt-outs.md` misses two ignore patterns → FB-6 verified (`5218e3e`)
- Spec — gate exclusions for `.verification-*` folders (scope creep?) → ruled out: user-approved, `Lint-approved-by: Thong` on `f73c197` and `bb13570`
- State — Retry error shows on whichever card is open, `src/app.tsx:358,484` → your call
- State — editing the text after an ambiguous failed Send reuses the slip and silently drops the edit, `card-chat-panel.tsx:103,124-130` → your call (binding a slip to its payload is a design choice)
- State — two board processes on one `board.db` can mark a delivered ping failed, `deliverer.ts:106,121` → your call (two boards per machine was already a slice-1 judgement call)
- Standards — `crypto.randomUUID()` in `src/components/card-chat-panel.tsx:103`; MODULES.md bans randomness outside adapters, but the checker scans only `modules/` → your call
- Standards — `CONTEXT.md:11` narrowed "_Avoid_: order" (commit `a684128`), which also stops the design-rule lint matching bare `order`; no `Lint-approved-by` (the guard does not watch CONTEXT.md) → approved by the user, 2026-12-02 ("approve the context.md")
- Standards — duplicated status validator `modules/chat/web.ts:32` / `modules/live/web.ts:31`; repeated waiter SQL join `sqlite-store.ts:143,153,250`; `entryId`/`entryKey`/`hasTrigger(key)` string ids in `waiter/lib/contract.ts` → your call
- Fix review — drain's crash restart (`sim/runner/waiter-runner.ts:441-453`) runs before one oracle checkpoint, so an intermediate D25 mismatch at that step could go unseen (low) → your call
- Verification — W7's sim-root-empty check fails when another waiter sim runs at the same time (shared `%TEMP%\tkitchen-waiter-sim`); a single `DST_SEED=<n>` run fails the batch-only coverage assertion → your call (documented in the feature file and the formal skill)

### Not covered by this slice
- The waiter reading the thread and replying → [03 The waiter reads and replies](wayfinder/03-waiter-reads-and-replies.md)
- Board pings in the aiNho export → later ticket (K7)
- Live home-PC GitHub OAuth + tunnel run → issue 06 (still open)
- Notifications, a `serve`-side Station for Waiter pings → out of scope

### Try it yourself
- `npm run build:web && node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` (with a private `TMP`/`TEMP`), then open the run dir's `checks.log`.
- Or by hand: `npm run board`, open two browsers on a card, post `@waiter can you look at this?`, and watch the label; lock `kitchen.db` for over 15 s to see `not delivered` and Retry.

## Checkout and environment

- Target: `C:/Hackathon/tkitchen` on `feature/waiter-board` @ `bb13570e763cf98098abfd9399ad1eb3e4e80acb`; Base `de43ae20848ba9c283ee81b5b7238faff62c45c9`. The worktree branch `feature/waiter-slice-2` (`1ab1402`) is merged into it.
- Uncommitted: QA notes on issues 07–11; this report, `feedback-slice-2.md`, the probes under `evidence/slice-2-probes/`, and the verification-skill sync.
- Windows 11, Node ≥ 22.19, `core.autocrlf=true`, so the gate ran in LF worktrees. Isolated `TKITCHEN_HOME` per run; the real `~/.tkitchen` was not touched.
- Evidence root: `.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/` (`drive/`, `formal/`, `probes/`, `p7/`, `jev/`, `jev-triage-1.md`, `slice-2.patch`, `state-leads.txt`).

## Requirements and results

| Req | Recipe | Command / actions | Expected | Actual | Harness | Jev | Coverage |
|---|---|---|---|---|---|---|---|
| S1 (D19, D25; 08, 11) | W1 | waiter journey; route tests; web-e2e ×5 | one ping, live received, stranger none | 3/3; 38/38 focused; 25/25 e2e | hard_pass | INCONCLUSIVE 0.19 (`jev/S1-r2`) | blocked on FB-1/FB-2 |
| S2 (D20; 09) | W2 | journey; live-chat slip tests | 200 first entry, one row, one ping | pass | hard_pass | VERIFIED 0.88 (`jev/S2`) | passed |
| S3 (D19, D27; 08) | W4 + DST | journey; 2,000 seeds | one ping after restart | 1; 0 violations | hard_pass | VERIFIED 0.89 (`jev/S3`) | passed |
| S4 (D23, D24; 10, 11) | W3 | journey with real lock | not_delivered, Retry → received, 409 | 4/4 | hard_pass | INCONCLUSIVE 0.77 (`jev/S4-r2`) | harness only |
| S5 (D21, D22; 07) | W5 + p7 | `p7-git-only-cli.mjs` | byte-identical with git Trigger | identical sha256 | hard_pass | VERIFIED 0.95 (`jev/S5-r2`) | passed |
| S6 (D29; 09) | W6 | journey; `upgrade.test.ts` | old chat kept, new ping works | 3/3 | hard_pass | VERIFIED 0.99 (`jev/S6`) | passed |
| Repo gate | — | `npm run verify` (LF worktree) | all checks pass | format, lint, guard, typecheck, seams, structure, 268 unit, 25 sim, build | pass | — | passed |
| Formal | verify-waiter-board-formal | mailbox model; 2,000-seed sweep; trace ×5; slice-1 sweep 300 | 0 violations, conformance | 753 states, mutants 6/6; 0 violations; 5/5 conform; 0 violations | hard_pass | — | passed |
| Replay | — | `DST_SEED=42` without trace | exit 0 | exit 1 (batch-only `gaveUp` assertion), no INV broken | harness quirk | — | your call |
| Regressions | journeys | export, round-and-notices, board | all pass | 6/6, 17/17, 6/6 (system curl) | pass | — | passed |

- Tests failing at Base `de43ae2`: none (239/239).
- The first waiter journey run failed W7's sim-root check (102/105) because the formal sweep was running at the same time on the shared temp root. With a private `TMP` it passed 105/105.

## Drift

- Adjustment: issues 07–11 still say `status: open`, although every acceptance criterion passed independent QA (comments in each issue). Record drift only; close them when the slice is accepted.
- Adjustment: the gate now skips `.verification-evidence` and `.verification-skills` (user-approved).
- Adjustment: CONTEXT.md narrowed the `order` ban (D26 introduced Order slip) → approved by the user.
- Missing: D27 crash points do not stop at the boundary → FB-5.
- Contradicted (fix, not reversal): issue 11 frame order → FB-1; issue 09 slip replay → FB-3; D25 catch-up status → FB-2.

## Ahead grounding

None: ticket 03 is still open and was not grilled while slice 2 was built.

## Feedback fixes (2026-12-02)

At the user's request ("we can fix from 1 -> 6 in here too"), FB-1..FB-6 were fixed in this session: `5218e3e` (FB-6), `ed4f1ae` (FB-1..FB-5), `38eac95` (FB-1 follow-up from the fix-diff review: wake even if announcing fails). Every item's Proof failed at `bb13570` and passes at `38eac95`.
- Gate: `npm run verify` 9/9 at `38eac95` (`fix-check2/verify4.log`). The first run hit the timing-sensitive `modules/lock/tests/lock-file.test.ts` "forced delayed takeover-recovery schedule has exactly one winner", which passed 3/3 alone and on the rerun. That module was not touched.
- Journey 105/105; probes 5/5; p7 PASS; trace conformance 5/5; 2,000 waiter seeds 0 violations (gaveUp 100, retryDelivered 100, crashInserted 489); board DST 300 seeds 0 violations; web-e2e 3/3 runs. Evidence: `fix-check/`, `fix-check2/`.
- Fix-diff review (regressions only): one medium finding, fixed in `38eac95`. One low finding (the drain checkpoint) is listed under Review.
- The fixer and the verifier were the same session. The judge edits are listed at the end of `feedback-slice-2.md`.

## Acceptance

Accepted by the user on 2026-12-02 ("accept this slide") at `38eac95`. Issues 07–11 closed. The review items marked "your call" stay open for a later pick.
