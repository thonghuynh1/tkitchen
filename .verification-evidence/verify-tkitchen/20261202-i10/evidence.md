# Issue 10 — give-up check and Retry (verification evidence)

Date: 2026-12-02 · Worktree: feature--waiter-slice-2 · Base: c2aec76 (issue 09)

## What was built

- `Deliverer` now honours `maxTries` (default 5). On the try that reaches it, it reads
  `inbox.hasTrigger(waiterPingId(cardId, entryId))`: true → `markDelivered`; false →
  `recordFailure(attempts)` + `markFailed`, no further timer. If the read itself throws, it is
  treated as another failed try (recordFailure with the last backoff) — never marked failed
  without a successful read.
- `WaiterMailbox.requeue(entryKey, now)` on `SqliteChatStore`: only a `failed` letter moves to
  `pending`, attempts 0, due_at = now; anything else is `not-retryable` and changes nothing.
- `ChatService.retryWaiter(viewer, { cardId, entryId })`: archived/unknown card → not-found,
  non-member → forbidden, unknown entry / no letter / not failed → not-retryable; on success it
  calls the `onWaiterLetter` hook (deliverer wake).
- Route `POST /v1/cards/:id/messages/:entryId/waiter-retry` (matched before the messages
  handlers; GET on it → 405): 404 card not found / 403 forbidden / 409 not retryable /
  202 `{ ok: true, status: "sending" }`. Wired in `modules/cli/lib/adapters/run.ts`.
- DST (`sim/waiter.sim.ts`, `sim/runner/waiter-runner.ts`): INV-009 oracle after every step,
  member Retry actions in the random loop and in drain, long-lock give-up, and a new broken
  guard `skip-giveup-check` (hasTrigger lied to false) that INV-009 must catch. Trace scenario
  now contains a `deliverFails` give-up step and a `memberRetries` step.
- Trace mode keeps `maxTries = 2` to match `mailbox.mjs` GIVE_UP.

## Red first

New tests failed before the fix: give-up test (extra 8000 ms timer, letter never failed) and
INV-009 counterexample (letter stayed pending).

## Results (all [[Observed]] at the committed HEAD)

- `npx vitest run modules/waiter/tests/` — give-up after 5 tries at t = 0/1/3/7/15 s with
  backoff delays 1000/2000/4000/8000 ms, no timer after; kitchen-holds variant delivered;
  crash-after-kitchen-write then long lock ends delivered with exactly 1 event row.
- `npx vitest run modules/board-http/tests/waiter-ping.test.ts` — Alice (member) retry of a
  failed letter → 202 sending, one `source='board'` row with the original waiterPingId, letter
  delivered; rejections (delivered/pending/no-@waiter/unknown entry → 409, stranger Bob → 403,
  archived card → 404, GET → 405) leave waiter_delivery and event snapshots byte-identical.
- DST sweep in `npm run verify`: waiter DST seeds=300 delivered=300 violations=0; board DST
  seeds=200 violations=0; broken guards incl. skip-giveup-check caught (INV-009).
- Trace: `DST_SEED=11 DST_TRACE_OUT=<this dir>/dst-trace-waiter.jsonl npx vitest run
  --config vitest.sim.config.ts sim/waiter.sim.ts`, then formal CLI on
  `.scratch/waiter-board/model/mailbox.mjs --trace dst-trace-waiter.jsonl` →
  "Trace conformance PASS (10 steps)"; trace contains deliverFails give-up and memberRetries.
  Model standalone: mailbox.mjs PASS (753 states, INV-005..INV-009, PRG-002).
- `npm run verify` (via tstack run-check --fresh): exit 0 — format, lint ratchet, lint guard,
  typecheck, seams, structure, unit tests 264 passed, sim tests 25 passed, web build.

## Notes

- Backoff semantics match issue 08/D23: waits before tries 1..5 are 0, 1, 2, 4, 8 s
  (first try immediate, then delays 1/2/4/8 s), so try times are 0, 1, 3, 7, 15 s.
- Issue file checkboxes left as-is, matching issues 08/09 practice in this repo; QA (q10)
  records the verdict.
