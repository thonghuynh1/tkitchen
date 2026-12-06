# Judge crash fences hold under every fault

Type: task
Status: open
Blocked by: —

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md) (D68, D69). Carried from slice 3 feedback [FB-16, D-2, D-3](../feedback-slice-3.md) by the user's pick on 2026-12-06 ("ticket 16, accept D2-D3").

## Question

How do the judge router and Pi adapter stop *all* further work at a `ProcessCrash`, and fence startup, under faults the shipped CLI does not produce today? None of these gaps has a production user path. They matter for DST crash fidelity (CODING_STANDARDS.md §1, INV-011) and for any future caller of the router API.

Confirmed gaps at `e06e471` (probes in `.scratch/waiter-board/evidence/slice-3-probes/`):

- **(a)** A recovery backoff sleep that rejects with an ordinary Error lets `start()` open the gate without recovery (`router.ts:137-176`). Probe: round3-router `-t "rejected recovery backoff keeps the boot gate closed"`.
- **(b)** A second `start()` deletes a live hold and fails the live session (`store.ts:431-448`). Probe: round3-router `-t "repeated start preserves or refuses a live hold"`.
- **(c)** After a latched `ProcessCrash`, a sleeping `failSession` / `applyJudgment` still writes kitchen.db and board.db (`router.ts:127-134,246-266,676-694`). Probes: round3-router `-t "crash latch fences sleeping failSession"` and `-t "crash latch fences sleeping applyJudgment"`.
- **(d)** A throwing `session.dispose()` masks the identical `ProcessCrash` (`pi-judge.ts:388-439`). Probe: round3-adapters `-t "M2"` (dispose cases).
- **Design follow-up for D68/D69:** the 28-microtask deadline window (`CRASH_SETTLE_TURNS`) and the 50 ms post-decide settle (`ACCEPT_SETTLE_MS`) are accepted heuristics, not bounds. A tie-free design publishes the crash synchronously to a supervisor, dispatches the run in the same continuation as its final check, and splits accepted moves from turn cleanup. It probably needs the DST pump and router probes to yield to the event loop. Reviewer probes: `.verification-evidence/qfix2-rereview-757b5cc/siblings-expanded.mjs` ("FB-10 Q6 extended through 64 microtasks", "FB-10 valid decide followed by prompt crash after 150 ms").

## Done when

The probes above pass (or are replaced by equivalent probes the indicate session accepts), the judge DST still shows 0 violations with every crash counter hit, and `pnpm run check` passes.

## Leads added at slice 3 re-verify round 3 (`7af2901`, not probed)

- A session created after an abort is disposed by `onCreated`, then still bound, so extension `session_start` hooks run on a disposed session (`pi-judge.ts:265-279,300-318`).
- A `ProcessCrash` thrown by the `onCreated` disposer during abort is only latched; `run()` returns `aborted` and the crash surfaces on the next call (`open-race.ts:47-70`).
- A busy zero-timeout `abandonRunning` in `stop()` leaves a hold until restart recovery (`router.ts:203-229`, `store.ts:457-477`).
- On Windows a failed delete-on-close guard open is silently ignored, and `unguard` is skipped if `release()` throws (`modules/lock/lib/adapters/lock-file.ts:156-161,265-283`).
