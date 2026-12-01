# Repair round 2 — FB-2 idle stream closes at the session expiry deadline

Base: 1509b84 (QA verdict: FB-2 fail on idle expiry only; prior /v1/me-triggered proof passes).

## Finding
A real SSE stream on a one-second session (real clock) stayed open at least 1,510 ms with no
traffic and closed only after a /v1/me request returned 401. Cleanup was triggered by requests,
writes, or the 25s keepalive — never by the deadline itself.

## Fix
- modules/identities/lib/service.ts: `sessionRemainingMs(sessionToken)` reports ms until the
  session's stored expiry on the service clock (null when unknown).
- modules/board-http/lib/adapters/live-routes.ts: at stream open, a chunked expiry timer
  (max 1h per chunk, unref'd) is scheduled for the session's remaining lifetime; on each wake it
  re-reads the remaining time and cleans up at or past the deadline — no request, frame, or
  keepalive needed. Round-1 mechanisms (session-ended listener, write-time re-validation,
  keepalive backstop) retained.
- modules/board-http/tests/live-chat.test.ts: new test "an idle SSE stream closes at the session
  expiry deadline without any request" (real clock, 1s TTL): stream closed within 1,500 ms,
  hub connectionCount 0. The round-1 request-triggered expiry test remains as a distinct case.

## Verification
- QA's exact idle-expiry.probe.test.ts and after-expiry.probe.test.ts (copied unchanged into this
  dir, importing the worktree): 2 passed.
- Logout regression (unmodified probes, fb2-drive.mjs): PASS ending a session closes its streams,
  exit 0, no post-logout leak.
- Focused suites (live-chat, live, identities, auth): 24/24.
- Full gate: nine .tstack/checks.json checks individually via run-check at the repair HEAD.
