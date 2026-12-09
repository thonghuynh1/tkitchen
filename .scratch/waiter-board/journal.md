# Waiter board journal

## Slice 1 — Board and card chat

### What was built
- [01 Identities and OAuth](issues/01-identities-and-oauth.md): built
- [02 Cards, invites and archive](issues/02-cards-invites-and-archive.md): built
- [03 Card chat and live SSE](issues/03-card-chat-and-live-sse.md): built
- [04 Board DST and model conformance](issues/04-board-dst-and-model-conformance.md): built (anti-vacuity gap fixed as FB-3)
- [05 Board web UI](issues/05-board-web-ui.md): built
- [06 HITL live GitHub and tunnel smoke](issues/06-hitl-live-github-and-tunnel-smoke.md): not run; stays open (see Waived)

### Drift
- D7: member lists showed `github:<id>`, not the login → fixed (FB-5: `CardSummary.members` carries `{id, login}`).
- D16: the web client catches up the open card from `after=0` on stream open and on chat open (`src/app.tsx:200`), not from `?after=<lastSeq>`; result is complete, only heavier. Adjustment; not queued (user accepted the slice without picking it).
- Chat entries use `replyToId` in code while the wire keeps `parentId`; `/v1/me` adds `authenticated: true`. Adjustments.

### Review
- Spec — chat history gap after live frames → confirmed, FB-1 verified
- Spec/State — stream outlives logout and session expiry → confirmed, FB-2 verified
- Spec — DST misses SQLite and route wiring; 50-seed baseline failed → confirmed, FB-3 verified
- Indicate — flaky web-e2e → confirmed, FB-4 verified
- Spec — D7 login not displayed → confirmed, FB-5 verified
- Standards — `node:crypto`/`Buffer` in pure lib → FB-6 verified (also `modules/export`)
- Standards — CONTEXT.md terms → FB-7 verified
- Judgement calls not queued (user accepted the slice; still open to a later call): late responses re-adding a removed card; stuck busy composer/dialog after network error; two board processes on one `board.db`; host-owner change; hand-rolled New card modal; duplicated `readJsonBody`; Work DAG prototype bundled; fix-diff findings (D16 `after=0`, export cursor decoder strictness, timer callbacks calling SQLite outside the error handler in `live-routes.ts:57,67`, stale hub index on handle re-register, empty login rejected by `cards/web.ts:67`).

### Verification and acceptance
- Report: [Slice 1 verification](verification-slice-1.md)
- Acceptance brief: S1 sign-in and stranger lockout — harness pass, Jev inconclusive; S2 invite, removal, Close sharing — verified; S3 live chat, catch-up, revocation — verified at `4a9c21c`; S4 soft-delete — harness pass, Jev inconclusive.
- Required checks: journey 88/88; FB probes all pass at `4a9c21c`; DST 2,000 seeds 0 violations; model 370 states; 5/5 traces conform; anti-vacuity gate catches 3/3 breaks; `npm run verify` passes in an LF worktree (239 unit, 23 sim, build); web-e2e 0/10 failures.
- Jev: S2 VERIFIED (`indicate-slice-1/jev/S2/jev.json`); S3 VERIFIED 0.92 (`reverify-slice-1-4a9c21c/jev-S3/jev.json`); S1 INCONCLUSIVE 0.75, S4 INCONCLUSIVE 0.31, DST INCONCLUSIVE 0.35 (`indicate-slice-1/jev/`).
- Feedback: [Slice 1 feedback](feedback-slice-1.md) — 7 verified, 0 ticketed, 0 residual.
- Waived or unchecked: issue 06 (real GitHub OAuth + Cloudflare tunnel) not run — user accepted the slice without it; real OAuth and the HTTPS tunnel stay unverified. Jev did not clear S1, S4 and the DST claim — they rest on harness proof only. `board.sh` blocked by group policy on `curl.exe`; journey S1 covers the page/asset check. Session expiry closing streams is proven by fix-session tests, not by a listed probe.
- User reaction: "accept the slice" (2026-12-01).

### What surprised us
- The DST drove in-memory doubles, so a broken SQLite archive guard passed 2,000 seeds; only a real-store unit assertion caught it.
- FB-2 needed two repair rounds: logout, then request-triggered expiry, then idle expiry with a timer.
- `core.autocrlf=true` makes `npm run verify` fail in this checkout; every gate ran in an LF worktree.
- `bg_run` (cmd.exe) cannot start `bash.exe` here: group policy.

### What we learned
- Anti-vacuity patches belong in the store and route layers, not only services; keep `gate-catches-guard-breaks.sh` as a standing check.
- Revocation must be keyed by session as well as user: ending any credential has to close its streams (D9 borrow, cookout ADR 0063).
- A `.gitattributes` with `* text=auto eol=lf` would remove the LF-worktree workaround (for `/retro`).

### Map updates
- Confirmed: [01 Board and card chat](wayfinder/01-board-and-card-chat.md) — D12–D18 delivered and accepted, except D12's tunnel path (issue 06, unverified).
- Parked: review judgement calls above, for a later pick.
- Feedback routed: none outside this slice.

## Slice 2 — Waiter ping reaches the kitchen

### What was built
- [07 Kitchen reads board Triggers](issues/07-kitchen-reads-board-triggers.md): built
- [08 Waiter mailbox delivers one ping](issues/08-waiter-mailbox-delivers-one-ping.md): built
- [09 Order slip: one Chat entry per Send](issues/09-order-slip-one-entry-per-send.md): built
- [10 Give up after 5 tries, and Retry](issues/10-give-up-check-and-retry.md): built
- [11 Waiter status label, live](issues/11-waiter-status-label-live.md): built (frame order and stale catch-up fixed as FB-1, FB-2)

### Drift
- CONTEXT.md narrowed the "_Avoid_: order" ban so `Order slip` (D26) is allowed (`a684128`, made without a lint approval because the guard does not watch CONTEXT.md) → approved by the user, 2026-12-02.
- D26: a seen Order slip now wins over field validation (FB-3); before, a replay with changed fields got 400.
- D25: a fault-injected crash now stops the deliverer at the boundary (`ProcessCrash` seam in `modules/platform`, FB-5); `run.ts` stops it on shutdown and its timers are unref'd (FB-4).

### Review
- Spec/State/Standards findings → FB-1..FB-6, all verified at `38eac95` (FB-6 in `5218e3e`, `Lint-approved-by: Thong`).
- Fix-diff review: a throwing announce skipped the delivery wake → fixed in `38eac95`.
- Judgement calls not queued (user accepted the slice; still open to a later call): Retry error shown on whichever card is open; an edit after an ambiguous failed Send is dropped by slip reuse; two boards on one `board.db`; `crypto.randomUUID()` in `card-chat-panel.tsx` (checker scans only `modules/`); duplicated validators and waiter SQL; drain's crash restart skipping one oracle checkpoint; W7's shared sim temp root; no ordering on the wire between `sending` and `not_delivered`.

### Verification and acceptance
- Report: [Slice 2 verification](verification-slice-2.md)
- Acceptance brief: S2 slip replay, S3 crash and restart, S5 git-only output unchanged, S6 board.db upgrade — verified; S1 one ping and live label, S4 give-up and Retry — harness pass, Jev inconclusive.
- Required checks at `38eac95`: `npm run verify` 9/9 (268 unit, 25 sim, build); journey 105/105; probes p1–p5 fail at `bb13570` and pass; p7 pass; mailbox model 753 states, mutants 6/6; trace conformance 5/5; 2,000 waiter seeds 0 violations (crashInserted 489); board DST 300 seeds 0 violations; web-e2e 3/3 runs.
- Jev: S2 0.88, S3 0.89, S5 0.95, S6 0.99 VERIFIED; S1 INCONCLUSIVE 0.44 (`jev/S1-r3`), S4 INCONCLUSIVE 0.77.
- Feedback: [Slice 2 feedback](feedback-slice-2.md) — 6 verified, 0 ticketed, 0 residual. Fixed and verified in the same session at the user's request; judge edits listed in the feedback file.
- Waived or unchecked: S1 and S4 rest on harness proof only; the real home-PC `board.db` upgrade was run on a downgraded fixture; issue 06 still open.
- User reaction: "accept this slide" (2026-12-02).

### What surprised us
- The DST's crash faults were swallowed by the deliverer's ordinary catch, so "crash after the kitchen write" was really "failed try"; only a boundary probe showed it.
- A probe "failure" can be vacuous: p1's reply case crashed on a missing fixture export and never reached its assertion.
- The lock module's delayed-takeover test failed once under the full gate and passed alone; timing-sensitive.

### What we learned
- Fault-injected crashes need a type every catch block lets through (`ProcessCrash`), or the sim tests a different program.
- Callbacks that announce work must not stand between a commit and the wake that finishes it (`try/finally`).
- Check each failing probe's error, not only its exit code, before calling it proof.

### Map updates
- Confirmed: [02 Waiter reaches the owner](wayfinder/02-waiter-reaches-the-owner.md) — D19–D30 delivered and accepted.
- Parked: review judgement calls above, for a later pick.
- Feedback routed: none outside this slice.

## Slice 3 — The waiter answers on the card

### What was built
- The host's judge (Pi SDK + `pi-claude-bridge`) reads the card chat and posts a `waiter` reply or escalation under the ping; labels move `received → thinking → replied` live, failures show `not answered · <reason> · Retry`. Issues 12–20; judge store in kitchen.db, outbox posting, caps, 180 s deadline, Retry re-check, archive abort, one board per home.

### Drift
- D68 (keep D39's "disposed after 10 s"), D69 (bounded crash windows: 28 microtask turns, 50 ms post-decide settle), D-4 (a hung session setup frees the host slot after the 10 s grace; captain's call).

### Review
- 13 initial findings (FB-1..FB-13), 3 more from fixes (FB-14, FB-15 introduced by repairs; FB-16 ticketed). Four re-verify rounds; each round's probes kept as tracked evidence in `evidence/slice-3-probes/` (router, adapters, round2–4).

### Verification and acceptance
- At `8918a48`: `pnpm run check` RESULT: PASS; journey 119/119; original probes 22/22; judge DST 2,000 seeds 0 violations (round 3) and 300 seeds after the FB-9 fix; model 8,724 states, 7/7 properties, 9/9 mutants; traces 20/20.
- Jev: S2, S6, S8 VERIFIED; S1, S3, S4, DST INCONCLUSIVE (harness proof only).
- Feedback: [Slice 3 feedback](feedback-slice-3.md) — 15 verified, 1 ticketed (FB-16 → wayfinder 12), decisions D-1..D-5 resolved.
- Waived or unchecked: J7 real-model smoke (issue 21) not run; FB-9's final fix was written and checked in the indicate session, not independently re-reviewed; waiter DST cleanup fails on this Windows host (same at `f8e0eff`).
- User reaction: "we can accept this slice" (2026-12-06).

### What surprised us
- Each repair round to the router's recovery code added new races (deferred timers, retry loops); FB-14, FB-15 and the FB-9 startup exit were all introduced by fixes.
- A fix session marked decision items "ACCEPTED" on its own; decisions must come back to the user.
- An unref'ed retry timer let the board exit 0 before it started; an IPC channel in the test harness hid it.
- Heavy concurrent runs on this Windows host produce false failures (`fetch failed`, `0xC0000142`, EPERM on temp cleanup).

### What we learned
- Fence every deferred write by the ping's current session or Retry generation, and gate starts behind recovery, instead of patching each race.
- Test CLI startup as a user starts it: no IPC, plain stdio.
- Run gates one at a time on a quiet machine before calling a failure real.

### Map updates
- Confirmed: [03 The waiter reads and replies](wayfinder/03-waiter-reads-and-replies.md) — delivered and accepted.
- New: [12 Judge crash fences hold under every fault](wayfinder/12-judge-crash-fences-hardening.md).
- Open: issue 21 (J7 HITL); merge `tstack-3eabe9e3` into `feature/waiter-board`.

## Slice 4 — A card holds a plan

### What was built
- `modules/plans`: one plan per card in kitchen.db with revisions, questions, verification, approval and hand-over, then steps run by an implementer and a fresh reviewer; `isLegal`, `nextActions` and `checkMoves` as the brain; a plans DST on real SQLite. Issues 22–24; no UI, CLI or runtime caller yet (tickets 09–11).

### Drift
- D70: approve, reject, hand_over and validate carry the revision their actor saw; a mismatch is stale (amends D53, D59).
- D71: the router acts only on the to-do list; R8 amended to match model INV-017 (no code change).

### Review
- 12 findings (FB-1..FB-12), 10 confirmed by failing probes at `4ba334b`; all picked fix now and fixed in one session (`938e391 3ab7316 c30925e`), verified in one re-verify round.
- D-2: the design model itself failed its dead-branch and mutant-coverage checks; fixed in indicate (33/33 mutants, full coverage, same 7,703 states).

### Verification and acceptance
- At `c30925e`: `pnpm run check` RESULT: PASS; `modules/plans` 126/126; DST 300 seeds 0 violations with all three crash points and three race kinds covered; traces conform for 5 seeds on both model parts; probes 10/10.
- Feedback: [Slice 4 feedback](feedback-slice-4.md) — 12 verified, decisions D-1..D-3 resolved.
- Waived or unchecked: Tier 2 + model+dst only (no user path exists yet, D62); Jev confidence ≥ 0.8 on only 4 of 11 triage items, the user picked the rest.
- User reaction: "accept this slice" (2026-12-07).

### What surprised us
- A decision made in indicate (D70) broke indicate's own probe setup: the fixture's approve and hand_over carried no revision, and the fix session could not edit probes, so FB-1 and FB-3 looked unfixable.
- The model passed its properties while failing its own dead-branch check; a passing model is not a checked model until coverage is clean.

### What we learned
- When a decision changes a contract, update every probe fixture that calls it in the same indicate turn, and rerun all probes against the old code to confirm they still fail for the right reason.
- Read exit codes before any command substitution (`rc=$?`), or every probe reports 0.

### Map updates
- Confirmed: [08 A card holds a plan](wayfinder/08-a-card-holds-a-plan.md) — delivered and accepted.
- Merged: `tstack-1119f8ae` fast-forwarded into `feature/waiter-board` (2026-12-07, `pnpm run check` PASS); `tstack-3eabe9e3` and `feat/dst-hegel` were already contained.

## Slice 5 — Plans move by themselves

### What was built
- Issues 25–28 (all closed): `plan_work` store and dispatcher Triggers; loopback `/v1/tk/plans/:planId/...` API and `tkitchen plan|work|question|step` CLI with `sha256(RUN_TOKEN)` scope; dispatcher with `LocalTerminalPiLauncher`; `PlanRouter` mechanical-first routing, judge plan-move outbox replay and board wiring; `sim/plans-move.sim.ts` and model `plans-move.mjs`.

### Drift
- D78: P1–P4 accepted at Tier 2; the real-CLI drive needs seams owned by ticket 11 (amends the "Drive scenario 9" proof requirement).
- D79: model follows D75 replacement work (INV-028); probe `s5-p8` count assertion fixed.

### Review
- 11 code-review findings and 1 formal gap (FB-1..FB-12), all picked fix now and fixed in one session (`fda47a7`..`769a5df`, FB-12 in `c1a5cb0`); FB-13 (`getBuiltinModule` in `board-plans.ts`) fixed in indicate; FB-14 (model drift after FB-3) fixed in indicate. All verified in one re-verify round.

### Verification and acceptance
- Report: [Slice 5 verification](verification-slice-5.md)
- Acceptance brief: all 5 scenarios verified at `166824f`; P1–P4 at Tier 2 + model+dst, loopback isolation on the real CLI.
- Required checks: probes p1–p9 exit 0 (p8 amended, fails at `25e3c58` per site); `pnpm run check` RESULT: PASS; DST 300 seeds plans-move/judge/plans 0 violations; 2000-seed sweep 0 (first indicate); model PASS, mutants 8/8 and 41/41, traces 1, 7, 11, 42, 1234 conform.
- Jev: triage only (`evidence/slice-5-probes/jev-triage-1.md`); verdicts were deterministic hard_pass.
- Feedback: [Slice 5 feedback](feedback-slice-5.md) — 14 verified, 0 ticketed, 0 residual.
- Waived or unchecked: no real model, no real `pwsh`/`pi` worker, no full real-CLI run (D78); router retry cap beyond 3 attempts unmodelled.
- User reaction: "FB-14 A and accept it" (2026-12-10).

### What surprised us
- A probe asserted an exact call count that only the buggy code could meet; three correct fixes looked unfixable until indicate amended it.
- Fixing FB-3 to match D75 silently broke model trace conformance for one seed; FB-3's own checks could not see it.
- The checkout moved hosts (`C:/Hackathon` → `F:/MyWork`) mid-slice, and the formal CLI path moved with it.
- A Windows EPERM on one seed's temp dir failed a 300-seed run once; the rerun was clean.

### What we learned
- A probe should assert outcomes, not internal call counts.
- A fix that changes routing must rerun the model traces, not only its own probe.
- On Windows, rerun a sim failure alone before filing it.

### Map updates
- Confirmed: [09 Plans move by themselves](wayfinder/09-plans-move-by-themselves.md) — delivered and accepted at Tier 2 (D78).
- Feedback routed: real-CLI seams → [11 The board runs a plan](wayfinder/11-the-board-runs-a-plan.md); real-model run → issue 21.
- Parked: `sim/runner/seed-profile.ts` uses `process.getBuiltinModule` (the FB-13 pattern), outside this slice.
