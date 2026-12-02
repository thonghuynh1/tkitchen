# Issue 10 — repair round 4 evidence

Base commit under repair: 8c91d04. QA findings: q10 independent report
`20261202-q10-8c91d04-independent/evidence.md`.

## Fixes

1. **Give-up window (~15 s) under real SQLite lock.** Root cause: the board's `KitchenStore`
   used `PRAGMA busy_timeout = 5000`, so each locked insert blocked ~5 s before throwing and
   the deliverer's backoff was added after that (QA observed the 5th try at 42.5 s).
   `KitchenStore` now takes `{ busyTimeoutMs }` (default still 5000 — git-round store policy
   unchanged, existing test still asserts 5000); `boardChat` in `run.ts` builds its inbox store
   with `busyTimeoutMs: 0` so a locked attempt fails promptly while the separate WAL
   `hasEvent` read still passes the write lock. `waiter-ping.test.ts` mirrors that wiring.
   New unit test: a prompt store throws on a locked write in < 4 s and `hasEvent` still reads.
2. **DST sweep at five tries.** `WaiterWorld` takes `maxTries` (default 5): seed sweep and
   broken-guard/crash controls run at 5; only the trace scenario runs at 2 to match
   `mailbox.mjs` GIVE_UP. Coverage is counted per seed (letter observed `failed`; a successful
   member Retry later `delivered`; crash-after-insert with the ping already in the kitchen)
   and the sim asserts all three counters > 0.
3. **Observed trace transitions + DST_SEED.** The trace scenario now takes the seed from
   `DST_SEED` (default 7) instead of a hardcoded world seed. Boundaries are instrumented, not
   reconstructed: a tracing `WaiterMailbox` proxy records the letter snapshot right after
   `requeue` returns, `FaultyKitchenInbox.afterInsert` records it right after the kitchen
   write, and the deliverer's `onChange("delivered")` records it right after the mark. The
   scenario throws if any boundary was not observed; `memberRetries` / `deliverInsert` /
   `deliverMark` frames are built from those snapshots.

## Results ([[Observed]])

- `npx vitest run modules/triggers/tests/board-trigger.test.ts modules/waiter/tests/
  modules/board-http/tests/waiter-ping.test.ts` — 14 passed.
- Five-try sweep: `waiter DST: seeds=300 delivered=300 violations=0 gaveUp=15
  retryDelivered=15 crashInserted=75`; broken guards incl. `skip-giveup-check` (INV-009)
  still caught; sim root empty.
- Trace: `DST_SEED=11 DST_TRACE_OUT=<this dir>/dst-trace-waiter.jsonl` + formal CLI on
  `mailbox.mjs` → "Trace conformance PASS (10 steps matched model + invariants)", with the
  observed give-up `deliverFails` and `memberRetries` frames.
- Real-lock probe (`probe.ts` in this dir, production stores + deliverer, board inbox
  busyTimeoutMs 0, continuous `BEGIN IMMEDIATE` lock): `letter status=failed attempts=5
  failedAtMs=15041 triggersWhileLocked=0`, `requeue=requeued`, `afterRetry triggers=1` →
  PROBE PASS (`probe.log`). Both sides of the deadline: a 21 s-class lock now leaves a failed,
  Retry-eligible letter at ~15 s instead of a pending letter at 42.5 s.
- `npm run verify` and the nine named gate checks: see the repair commit's run-check records.
