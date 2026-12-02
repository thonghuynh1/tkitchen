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
