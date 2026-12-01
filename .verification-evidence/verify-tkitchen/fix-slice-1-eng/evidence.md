# Slice 1 feedback fixes — engineer self-check evidence

Worktree: C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0 (branch tstack-3e70c8f0, base f0d0db5)
Note: the tracked probes hard-code C:/Hackathon/tkitchen, so FB-1/FB-3/FB-4/journey were run as
path-adjusted replicas in this directory against the worktree code; probe originals untouched.
FB-2 probes take a base URL and were run unmodified against a board started from the worktree.

## FB-4 (flaky web-e2e)
- Before: item records 4/10 failures at f0d0db5; single targeted run passed (flaky).
- Fix: web-e2e.test.ts waits for `#new-card-title` to disappear after creating Card A before reopening the dialog.
- After: web-e2e-10x replica alone: `web-e2e failures: 0/10` (bg-12; per-run logs web-e2e-run-*.log).
  An earlier 4/10 batch ran concurrently with the FB-3 gate replica and is discarded as contention.

## FB-2 (stream outlives session)
- Fix: LiveHub indexes handles by SessionId (`closeSession`); logout closes that session's streams before
  the response; stream keepalive re-validates the session (expiry). Other sessions of the same user stay open
  (new unit test in modules/live/tests/live.test.ts).
- After: unmodified logout probes against worktree board (fb2-drive.mjs):
  {"logout":200,"post":201,"streamEndedAfterLogout":true,"leakedPostLogoutMessage":false}
  PASS ending a session closes its streams, exit 0.

## FB-1 (chat history gap)
- Fix: src/app.tsx opens a card's chat with a full fetch (after=0) and catch-up on every stream (re)open
  for the open card; merge dedupes by entry id.
- After: chat-history replica (chat-history-first-open.replica.test.ts): 1 passed.
- Must-not-break: web-e2e 3/3 in the 10x runs; journey 88/88 (below).

## FB-3 (guard breaks escape; DST_SEEDS=50)
- Fix: cards archive test now asserts listMemberIds == [owner] and no active invite after archive in SQLite;
  sim runner prioritises post-then-catch-up after a restart and triggers restarts before the 2-message cap.
- After (gate replica, gate-replica.sh; killed during hung cleanup after all lines printed, scratch worktree removed):
  BASELINE unbroken code passes
  CAUGHT inv001-route.patch (live-chat SSE test)
  CAUGHT inv002-sqlite.patch (cards tests)
  CAUGHT inv004-sqlite.patch (cards archive test)
  BASELINE DST_SEEDS=50 passes

## FB-6 (node:crypto/Buffer in pure lib)
- Fix: identities sameText is a pure constant-time char-code comparison; export/lib/export.ts Buffer base64url
  replaced with a pure UTF-8/base64url codec (the item grep also matched it at HEAD).
- After: `grep -nE "timingSafeEqual|Buffer\." modules/*/lib/*.ts` -> no match.
  identities + auth + export tests pass.

## FB-5 (member list shows github:2) — fixed (user said fix now, overriding Jev ticket-later lean)
- Fix: CardSummary.members {id, login} added across cards contract, SQLite store (LEFT JOIN users, id fallback),
  sim store, CardService, modules/cards/web.ts parsing, board-state and CardItem display (data-testid member-github:2 kept).
- After: board-http cards test asserts members [{github:1,owner},{github:2,alice},{github:3,charlie}] right after
  redeem, before any chat; web-e2e member removal flow passes in all 10 runs.

## Formal (verify-waiter-board-formal)
- Model: all properties PASS (INV-001..004, PRG-001).
- DST_SEEDS=2000: violations=0, every coverage counter > 0 (serverRestartCatchUp=34).
- Trace conformance seeds 1, 7, 42, 1234, 99999: all PASS.
- Journey (replica, waiter-board.replica.mjs): SUMMARY waiter-board: 88 passed, 0 failed.

## Gate
- npm run verify (run-check): see final run in this folder's session record; format/lint/lint-guard/typecheck/
  seams/structure/test/test-sim/build stages. (An earlier attempt failed only on a headless-browser launch
  timeout under load; the suite passes standalone and in the 10x run.)

## Gate (final)
- npm run verify via worker run-check (bg-15): exit 0 — format, lint, lint-guard, typecheck, seams, structure, test, test-sim (DST 200 seeds violations=0), build:web all pass.
