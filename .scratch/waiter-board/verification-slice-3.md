# Slice 3 verification — The waiter answers on the card

## Acceptance brief

**Before this slice:** a `@waiter` ping reached the host's kitchen and showed `received`, but nobody answered it.
**After this slice:** the host's judge reads the whole card chat and posts a `waiter` reply under the ping. The label moves `thinking… → replied` live. Failures show `not answered · <reason> · Retry`.
**Tier:** Tier 1 for the store, CLI and upgrade paths (real SQLite, real `tkitchen` CLI in an isolated world). The live judge path is proven with a scripted judge runner in integration tests. The real Pi/Claude judge is the HITL check J7 (issue 21), not run yet.

```gherkin
Feature: The waiter reads the card chat and replies under the ping

  # ⏸ INCONCLUSIVE — harness pass (5 integration tests); Jev INCONCLUSIVE 0.19 (3_low_confidence)
  Scenario: A ping gets a waiter reply under it, live and after reconnect
    Given a card with a scripted judge runner on real SQLite stores
    When a member posts "@waiter …"
    Then the label reaches "replied" live, one waiter-authored entry with the badge sits under the ping, and one judge Disposition holds judgmentId, tokens and sessionFile

  # ✅ VERIFIED — harness pass; Jev VERIFIED (supports 0.93)
  Scenario: Escalating tags the Host owner
    Given the scripted judge returns escalate
    Then the reply starts "@<owner login>" (or "Host owner:") and the Disposition outcome is "escalated"

  # ⏸ INCONCLUSIVE — harness pass; Jev INCONCLUSIVE (threshold p_yes 0.66)
  Scenario: A second ping while the judge runs waits and is judged once
    Given ping A is being judged on a card
    When ping B arrives
    Then B stays "received", then a second session answers it

  # ⏸ INCONCLUSIVE — harness pass (router outbox tests, J3 restart replay, 2,000 DST seeds); Jev INCONCLUSIVE 0.49
  Scenario: A crash or busy board.db still posts each reply once
    Given a committed judgment
    When the board crashes before posting, or the reply write gets SQLITE_BUSY
    Then the restart or retry posts it once under its fixed id, and "replied" follows the reply

  # ❌ FAILED — FB-2, FB-4, FB-11 (probes fail at f8e0eff)
  Scenario: Failures, caps, timeout and no-judge show not answered with Retry
    Given a host with no model (CLI) or a scripted failing judge (integration)
    Then the ping shows "not answered · <reason>" with Retry, and Retry returns 202 "received" (CLI J2, J4 pass)
    But Retry after a Ready run failed does not re-check readiness (FB-2)
    And a transient board.db failure leaves the label at "thinking"/"received" with no Retry (FB-4)

  # ✅ VERIFIED — harness pass; Jev VERIFIED (supports 0.91)
  Scenario: Stale GET cannot undo a newer waiter label
    Given the browser state holds a rev 3 "replied" label
    When a GET with the ping at rev 2 "thinking" arrives
    Then the label stays "replied"

  # ❌ FAILED — FB-1, FB-8 (probes fail at f8e0eff)
  Scenario: Archiving a card stops judging and suppresses unposted replies
    Given pending pings, a running session, or an unposted judgment on card C1
    When the owner archives C1
    Then pending pings are skipped and unposted replies suppressed (tests pass)
    But the host slot is freed 10 s later while the aborted session still runs (FB-1)
    And an archive during session creation still sends one prompt (FB-8)

  # ✅ VERIFIED — harness pass (CLI J3, J5 + upgrade tests); Jev VERIFIED (supports 0.81)
  Scenario: Stores upgrade in place, notices stay git-only, one board per home
    Given a v1 kitchen.db and a slice-2 board.db in an isolated home
    When tkitchen board starts
    Then both upgrade keeping rows, notices history is byte-identical, and a second board exits 1 while serve runs
```

- **Evidence:** journey `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` → 119/119 (`.verification-evidence/indicate-slice-3/journey/report.md`); formal → `.verification-evidence/indicate-slice-3/formal/report.md`; Jev → `.verification-evidence/indicate-slice-3/jev/<ID>/jev.json`; probes → `.scratch/waiter-board/evidence/slice-3-probes/`.
- **What this proves:** store upgrades, the outbox, labels, the board lock and git-only readers work through the real CLI on real SQLite. The router keeps INV-010..INV-015 and PRG-003 across 2,000 seeded schedules within the model's bounds.
- **What this does not prove:** a real model answer (J7, issue 21, HITL). Whether the real bridge resolves `claude-bridge-2/claude-opus-5-5` (J1 ran offline; the probe has no check-only mode). Recovery from transient SQLite failures outside the DST's fault set (FB-4, FB-5, FB-6 show the DST misses them). S1, S3, S4 and the DST claim rest on harness proof only; Jev could not clear them.

### Review
- State/Spec — host slot freed while aborted session runs, `router.ts:223` → FB-1
- Spec — Retry does not re-check readiness, `router.ts:161` → FB-2
- Spec/State — deadline fence uses pre-lock time, `router.ts:592`, `store.ts:280` → FB-3
- Spec/State — failed projection strands label, `router.ts:201,340` → FB-4
- State — stale compensation reverts `replied`, `router.ts:502` → FB-5
- State — takeHold / settlement write failure strands ping, `router.ts:421,611` → FB-6
- Spec — valid `decide` does not end the session, `pi-judge.ts:315` → FB-7
- State — abort during session creation still prompts, `pi-judge.ts:522` → FB-8
- State — SIGTERM waits behind readiness, `run.ts:324` → FB-9
- Standards — `ProcessCrash` swallowed, `pi-judge.ts:361,496,523`, `judge-probe.ts:85`, `router.ts:462` → FB-10
- Standards — Retry skips wake when announcing throws, `chat/lib/service.ts:59`, `run.ts:204` → FB-11 (CLI delivery publisher ruled out by probe)
- Spec — flattened escalation drops `@<ping author>`, `router.ts:620` → FB-12
- Standards — no Judge term in `CONTEXT.md` → FB-13
- Standards — test deadlines raised to pass under gate load (`web-e2e.test.ts`, `headless-browser.ts:268`, `export.test.ts`, `walking-skeleton.test.ts`; issue 18 QA round 2, `c0b19fe`) → your call (AGENTS.md: never loosen a test to get green)
- Spec — thinking level hard-coded to `medium` (`pi-judge.ts:16,251`), not in D40 → your call
- Standards smells (judgement): duplicated status validation `chat/web.ts:34` / `live/web.ts:27`; router reads `SQLITE_BUSY` errcode directly `router.ts:71`; unused `sessionKey` in `replayLines` `router.ts:313`; repeated `BEGIN IMMEDIATE` retry `store.ts:72-120` → your call
- State (pre-existing) — GET merge ignores buffered status for an unseen entry, `src/app.tsx:102,177` → your call

## Checkout and environment

- `F:/MyWork/tkitchen` at `f8e0eff29a61f875912c07234e8abc3e23722dc1` (`feature/waiter-board`); uncommitted: `.scratch/waiter-board/issues/16-*.md` (QA verdict lines). Base `ab279b0`. Windows 11, Node ≥ 22.19, pnpm.
- The range `ab279b0..HEAD` also holds toolchain alignment (lint, seams, tsconfig, `scripts/check.ts`): out of this slice's scope.
- All 10 issue files (12–21) still say `status: open`; issues 12–20 are committed, issue 21 is HITL and not run.

## Results

| Obligation | Command / recipe | Harness | Jev | Status |
|---|---|---|---|---|
| Gate | `pnpm run check` (private TMP + `GIT_CEILING_DIRECTORIES`) | `RESULT: PASS` | — | passed |
| J1 Pi pins, SDK boundary, prompt-free `check()` | journey J1 (offline) | pass | — | passed, real bridge unverified |
| J2 no-model ping → `no waiter on this host` (SSE + catch-up) | journey J2 (CLI) | pass | — | passed |
| J3 upgrades, outbox replay, `board.lock` | journey J3 (CLI) + integration | pass | S8 VERIFIED | passed |
| J4 failures, caps, deadline, Retry, rev, archive | journey J4 + integration | pass | — | failed by FB-1, 2, 4, 8, 11 |
| J5 notices/export byte-identical | journey J5 (CLI) | pass | S8 VERIFIED | passed |
| J6 model | `cli.js model/judge.mjs` | 8,724 states, 7/7 props, 9/9 mutants | DST INCONCLUSIVE | harness pass |
| J6 DST | `DST_SEEDS=2000 … sim/judge.sim.ts` | 0 violations, all counters > 0, 207 s | DST INCONCLUSIVE | harness pass |
| J6 traces | seeds 1, 7, 11, 42, 1234 | 20/20 conform | — | passed |
| Regressions | board 300, waiter 300 seeds | 0 / 0 | — | passed (waiter after one Windows `ENOTEMPTY` rerun) |
| Guard breaks | judge anti-vacuity patches | 9/9 caught | — | passed |
| J7 HITL | issue 21 | not run | — | pending, needs you |
| Review probes | `.scratch/waiter-board/evidence/slice-3-probes/` | 21 fail as predicted | — | 12 findings confirmed |

## Proof limits and environment notes

- `pnpm run check` timed out in one CLI test when the private temp dir sat inside the repo (the non-git fixture inherited the repo's git). It passes with `GIT_CEILING_DIRECTORIES`. Two probe-session gate runs hit the 180 s tool limit or a shared coverage dir while other vitest runs were going; neither is a slice failure.
- The waiter 300-seed sweep failed once on Windows temp cleanup (`ENOTEMPTY`) and passed on rerun.
- Jev INCONCLUSIVE for S1 (scripted runner; no real model), S3 (one reply per ping not asserted per ping), S4 (busy is injected, not a real lock), DST (bounded model).

## Re-verify round 1 — 2026-12-05 at `f351be7`

Fixes are on branch `tstack-3eabe9e3` (worktree `F:/MyWork/worktrees/tkitchen/tstack-3eabe9e3`, 4 fix commits `460c8a1..f351be7` on top of `afe3d5d`), not yet merged into `feature/waiter-board`.

| Check | Result |
|---|---|
| Original probes (router 9, adapters 13) | 22/22 pass |
| Unit/integration (judge, board-http, chat, cli, triggers) | 150/150 |
| Judge DST 300 seeds | 0 violations, all counters > 0, 0 leftovers |
| Board DST 300 / waiter DST 300 | 0 / 0 (waiter: one Windows `ENOTEMPTY` standalone, clean in journey W7) |
| Model + traces | 8,724 states, 7/7 properties; 20/20 traces |
| Journey | 119/119 |
| `pnpm run check` | `RESULT: PASS` |
| Fresh review + round-2 probes (`round2-router`, `round2-adapters`) | 10 of 13 claims confirmed, 3 ruled out |

Verified: FB-1, FB-3, FB-4, FB-5, FB-7, FB-11, FB-12, FB-13. Reopened (sibling cases fail): FB-2, FB-6, FB-8, FB-9, FB-10. New: FB-14 (from the FB-4 fix), FB-15 (from the FB-10 fix), decision D-1 (D39 wording vs SDK `dispose()`). Ruled out: Q1 overlap on stalled open, P6 (archive after apply is suppressed per D48), P7 in production (clockless store not on the judge path; residual).

Test change accepted: `modules/judge/tests/router-faults.test.ts:38` now expects `received` (not `thinking`) for ping B after the 10 s grace, which is FB-1's Expected. `lint/baseline.json` and `scripts/lint-ratchet.ts` changes in the range belong to the plans commits, not the slice-3 fixes.

Evidence: `.verification-evidence/indicate-slice-3/reverify-1/`.

## Re-verify round 2 — 2026-12-06 at `e06e471`

Branch `tstack-3eabe9e3` (5 more fix commits `eebc2c2..e06e471`), still not merged into `feature/waiter-board`.

| Check | Result |
|---|---|
| Original probes (router 9, adapters 13) | 22/22 pass |
| Round-2 probes | 12/14; Q2 = D-1, P7 = known clockless-store residual (not on the judge path) |
| Reviewer scripts (qfix2) | pass except Q6 offset 28 (D-2) and crash 150 ms after decide (D-3) |
| App tests | 151/151 |
| Judge DST 300 + 2,000 seeds | 0 violations, all counters hit |
| Board DST 300 | 0 violations |
| Waiter DST 300 | Windows `EPERM`/`ENOTEMPTY` seed cleanup in 4/4 runs, same at `f8e0eff`: environment, not this slice |
| Model + traces | 8,724 states, 7/7 properties, 9/9 mutants; 20/20 traces |
| Journey | 119/119 on a quiet machine; 111/112 and 100/107 under concurrent load (`fetch failed` in W4, `0xC0000142`) |
| `pnpm run check` | `RESULT: PASS` (quiet machine); FAIL once under concurrent load |
| Round-3 probes (`round3-router`, `round3-adapters`) | 9 of 11 claims confirmed, 2 ruled out (N2 with real timers, M2 gate within the window) |

Verified: FB-2, FB-3, FB-4, FB-5, FB-7, FB-8, FB-10, FB-11, FB-12, FB-13, FB-14, FB-15. Reopened, reachable in production: FB-1 (a hung session open holds the host slot forever, M4), FB-6 (compensation under contention loses the wake, N1), FB-9 (check after stop, N4; contended v1 upgrade misses the 5 s drain, M1). New: FB-16 (four fences that fail only under injected faults; Jev ticket-later 0.94). Decisions open: D-1, D-2, D-3 (D-2/D-3 reset from the fix session's self-acceptance).

Evidence: `.verification-evidence/indicate-slice-3/reverify-2/`.

## Re-verify round 3 — 2026-12-06 at `7af2901`

Fix commits `5f3a057`, `7af2901` on `tstack-3eabe9e3` (not merged). Run one at a time on a quiet machine.

| Check | Result |
|---|---|
| Probes, all six configs | original 22/22; every other non-pass is an accepted or ticketed item (Q1 D-4, Q2 D68, P7 residual, N2 ruled out, N3/N5/M2 FB-16, M3 30 ms D69) |
| Reviewer scripts | only D69 failures (Q6 offset 28, crash 150 ms after decide) |
| App tests (+ lock) | 168/168 |
| DST | judge 300 + 2,000, board 300, waiter 300: 0 violations |
| Model + traces | 7/7 properties, 9/9 mutants, 20/20 traces |
| Journey | 119/119 first run |
| `pnpm run check` | `RESULT: PASS` |
| Round-4 probe K1 (`round4/k1-busy-upgrade-start.mjs`) | **fails**: plain `tkitchen board` exits 0 in 2.4 s without starting while another process writes kitchen.db |

Verified: FB-1, FB-6 (plus all items verified in round 2). Reopened: FB-9 (regression from its own fix, K1). D-4 resolved by the captain; awaiting the user's ratification. Four unprobed leads added to wayfinder 12.

Evidence: `.verification-evidence/indicate-slice-3/reverify-3/`.

## FB-9 fix — 2026-12-06, commit `8918a48`

Fixed in this session at the user's request. Regression tests fail before and pass after; K1 passes; original probes 22/22; remaining probe failures are only accepted/ticketed items (P7, Q1, Q2, N2, N3a, N3b, N5 ×2, M2 ×3, M3); judge DST 300 seeds 0 violations; journey 119/119; `pnpm run check` RESULT: PASS. Side observation: one gate run under load failed `serve-lock.test.ts` "dead pid lock is taken over" with EPERM reading `kitchen.lock` (lock code from `7af2901`); it passed 2/2 alone and in the next full gate. Evidence: `.verification-evidence/indicate-slice-3/fix-fb9/`.
