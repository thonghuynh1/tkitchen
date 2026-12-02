# Repair round 1 — FB-2 session expiry closes live streams

Base: 3f301e4 (QA verdict: FB-2 fail on expiry only; all other items pass).

## Finding
QA expiry probe (after-expiry.probe.test.ts): opened SSE, advanced the fixture clock past the session
TTL, GET /v1/me returned 401, but the SSE transport stayed open and the hub still held 1 handle.
Treatment only re-validated the session on the 25s keepalive, not at expiry or before a write.

## Fix
- modules/identities/lib/service.ts: IdentityService now notifies a session-ended listener when
  viewer() deletes an expired session and on signOut().
- modules/board-http/lib/adapters/server.ts: startBoardServer wires that listener to
  live.closeSession(sessionId); cleared on server close.
- modules/board-http/lib/adapters/live-routes.ts: every stream write re-validates the session and
  cleans up instead of writing when it is gone (keepalive re-validation remains as backstop).
- modules/board-http/tests/live-chat.test.ts: mutable fixture clock + short TTL; new test
  "session expiry closes the board SSE stream without waiting for the next keepalive" asserts
  /v1/me 401, stream closed within 300ms, hub connectionCount 0.

## Verification
- New expiry test + live/identities/auth suites: 23/23 passed.
- QA's exact after-expiry.probe.test.ts (copied unchanged into this dir, imports the worktree):
  1 passed — transport closed, openHandles 0 (was: still open, 1).
- FB-2 logout regression (unmodified probes, fb2-drive.mjs): logout 200, post 201,
  streamEndedAfterLogout true, leakedPostLogoutMessage false, PASS exit 0.
- Full gate: nine .tstack/checks.json checks individually via run-check at the repair HEAD (see bg log).
