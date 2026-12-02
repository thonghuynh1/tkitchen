# Issue 11 evidence: waiter status label live

Commit: 5034489 feat(waiter): live status label on the ping, with Retry (issue 11)
Branch: feature/waiter-slice-2 (LF worktree)

## What was built

- `ChatEntry.waiter: { status: LetterStatus } | null` from a LEFT JOIN on
  `waiter_delivery` in SqliteChatStore (pending -> wire `sending`,
  delivered -> `received`, failed -> `not_delivered`); plain messages carry
  `null`. In-memory sim store returns `waiter: null`.
- `LiveFrameKind` and the web frame parser gain `waiter_status`
  `{ cardId, entryId, status }` (unknown status -> null frame).
- Deliverer `onChange` is wired in `run.ts` to broadcast `waiter_status` to
  current card members only on delivered/failed. Retry broadcasts `sending`
  from the retry route through a pre-wake callback on
  `ChatService.retryWaiter`, so the frame precedes the deliverer wake and a
  fast redelivery cannot invert `sending`/`received`. A new ping needs no
  extra frame: `message_created` carries `waiter: { status: "sending" }`.
- Web: `WebChatEntry.waiter` parsed and validated; the entry row shows
  `sending to waiter…` / `✓ received` / `not delivered` plus a Retry button
  (`aria-label="Retry waiter ping"`); `retryWaiterPing` in board-api;
  `app.tsx` applies `waiter_status` frames and buffers a status that arrives
  before its `message_created` (delivery can complete during the POST, so
  the status frame can precede the message frame). No optimistic local
  status on Retry: the server frame is the source of truth, after a race
  where the clicker's own optimistic `sending` overwrote the already
  delivered `received` frame.

## Checks run

- `npx vitest run modules/board-http/tests/live-chat.test.ts` — new test
  `chat entries carry waiter status`: POST @waiter -> `sending`, plain ->
  `null`, after delivery catch-up -> `received`. Passed.
- `npx vitest run modules/board-http/tests/waiter-ping.test.ts` — new test
  `waiter_status frames reach current members only`: member gets `received`,
  then under a real kitchen write lock `not_delivered`, after member Retry
  `sending` then `received`; stranger Bob and a removed member get no
  waiter frame. Passed.
- `npx vitest run modules/board-http/tests/web-e2e.test.ts` — new test
  `waiter status label updates live and Retry recovers`: two headless
  browsers, owner posts through the real composer under a locked kitchen,
  both pages show `sending to waiter…` then `not delivered` without reload,
  Alice clicks `Retry waiter ping`, both show `✓ received`, kitchen.db has
  exactly 1 board row for the ping. Passed (whole file: 5 passed).
- `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`
  — seeds=300 delivered=300 violations=0 gaveUp=15 retryDelivered=15
  crashInserted=75; the new test-only `drop-failed-frame` guard is caught
  by the D25 oracle within the guard sweep; sim temp root empty.
- Trace: `DST_SEED=11 DST_TRACE_OUT=.../20261202-i11/trace-11.jsonl` then
  the formal CLI on `mailbox.mjs` -> "Trace conformance PASS (10 steps)".
- Journey: `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs
  C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-i11-waiter-board-r2`
  -> SUMMARY waiter-board: 96 passed, 0 failed. New W1 (one ping, live
  received, catch-up received, plain null), W2 (repeated POST one entry/one
  ping, missing slip 400 writes nothing), W3 (locked past give-up ->
  not delivered, member Retry 202 sending -> received, one ping, Retry on
  delivered -> 409), W5 (notices --history and export --json print no board
  ping). The journey also now sends Order slips on chat posts and asserts
  kitchen.db board pings instead of the pre-slice-2 "kitchen.db absent".
  Note: re-running a journey into the same run dir accumulates kitchen.db
  rows; use a fresh run dir per run.
- `npm run verify` through worker `run-check` at HEAD 5034489 -> exit 0
  (format, lint ratchet + guard, typecheck, web build, seams, structure,
  all tests, board DST 200 seeds, round sim, waiter DST 300 seeds).

## Formal skill note

verify-waiter-board-formal applies because modules/chat, modules/live,
modules/board-http and sim/ changed. The waiter DST (300 seeds), the
mailbox trace conformance, and the board DST inside `npm run verify`
(200 seeds, violations=0, all coverage counters > 0) cover the changed
surface; the removed/stranger waiter_status assertions run as part of the
waiter DST oracle on every seed.

## Repair round 5 (journey W1-W7 completeness)

Commit: 1ab1402 test(waiter): journey covers W4 crash/restart, W6 upgrade, W7 DST (issue 11 repair)

Independent QA at 5034489 failed only the journey criterion: the journey
printed W1, W2, W3 and W5 but not W4, W6 or W7, and three implemented
checks had holes. The journey now also:

- W3 short lock: holds a kitchen write lock for 2 s, releases it, and the
  ping lands without Retry (one board event, letter delivered).
- W1: asserts stranger Bob receives no waiter_status frame at all.
- W5: captures `notices --history --json` and `export --json` before and
  after a new board ping and requires byte-identical stdout.
- W4: posts under a locked kitchen (letter pending, no board event),
  kills the board, releases the lock, restarts, and the pending letter is
  delivered exactly once (catch-up received, one board event).
- W6: builds a board.db in a second TKITCHEN_HOME, downgrades it to the
  slice-1 schema (drops messages_order_slip index, order_slip column and
  waiter_delivery), restarts on it, old chat stays readable with waiter
  null, and a new ping is delivered on the upgraded db.
- W7: the journey itself runs DST_SEEDS=300 waiter sim (violations=0),
  then a seed-11 trace which the formal CLI checks against mailbox.mjs
  (Trace conformance PASS, 10 steps).
- A manifest check fails the journey unless a PASS line exists for every
  W1-W7 prefix.

Run: `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs
C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-i11-repair-r5b`
-> SUMMARY waiter-board: 105 passed, 0 failed, with PASS lines for W1-W7
and the W manifest check. An earlier run into 20261202-i11-repair-r5 failed
only the W6 new-ping hash (a literal backslash in the journey's inline
sha256 input); fixed and rerun fresh.

`npm run verify` and all nine individual gate checks passed at 1ab1402
through the worker run-check gate.
