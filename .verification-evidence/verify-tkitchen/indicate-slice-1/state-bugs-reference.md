# State Bugs, Absence Parity, and Lead Ledger

A state bug needs a named state and an event or sequence. If a single call with fresh state fails the same way, it is a regular defect, not a state bug.

## 12 State-Bug Kinds

Check every lead against the kinds that apply:

1. **Impossible states** — flags or fields that must never coexist (`isLoading && error`, `data && error`, selection pointing at a deleted item).
2. **Unchecked transitions** — status/flag written without checking source state; guard exists only in the UI while the handler/API/worker accepts the event in any phase.
3. **Unhandled states** — new enum/status/union member missing from a `switch`, map, filter, serializer, or permission check, or silently absorbed by `default`.
4. **Stuck states** — loading/busy/locked flag stays set after an error, early return, timeout, cancel, or unmount; waiting state with no exit or recovery path.
5. **Event order** — duplicate delivery (webhook/queue/double-submit), late arrival after phase ended, out-of-order pair, overlapping starts, or slower earlier response overwriting a newer one.
6. **Check then act** — reading a phase, crossing an `await`, callback, IPC, lock release, or transaction boundary, then acting on the stale reading without checking generation/epoch/revision/AbortSignal.
7. **Stale copies** — derived value, cache, mirror, counter, or optimistic update drifts from its source because one writer skips updating or rolling it back.
8. **Lifecycle order** — use before init, use after close/dispose/unmount, or async work/timers/subscriptions outliving their phase and writing into a later one.
9. **Stored state** — persisted shape changes without migration; rehydration restores an in-flight/impossible phase; state write and side effect separated across a crash boundary; per-item loop writes without transaction/checkpoint.
10. **Retries and timers** — unbounded retry, retry continuing after cancel/success, retrying a non-idempotent effect, or timer/debounce not cleared when phase ends.
11. **Hidden modes** — an event means different things in an implicit mode (editing, modal open, offline, read-only) and one handler ignores or fails to reset it.
12. **Error paths** — `catch` / error callback swallows or logs and leaves partial state behind; error thrown during cleanup skips remaining cleanup.

## 9 Absence Checks (What Line-by-Line Review Misses)

- **Exit parity:** For every handler setting a busy flag, lock, status, counter, or resource, list every exit (normal return, early return, `throw`, rejected `await`, `catch`, `break`/`continue`, cancel, timeout, unmount). Only `finally` / `defer` / `using` covers all exits.
- **Sibling parity:** List every writer of the same state value and compare companion calls (persist, emit, invalidate cache, bump revision, acquire/release). A writer skipping a companion call is a finding unless proved unnecessary on every path including restart.
- **Pair parity:** For every `inc`/`dec`, `add`/`remove`, `open`/`close`, `lock`/`unlock`, `setX(true)`/`setX(false)`, confirm every path running one side runs the other.
- **Inverse parity:** For every forward/undo pair (archive/restore, connect/close, mark/unmark), verify the inverse clears every field and derived flag the forward side writes.
- **New-path parity:** When a diff adds a bulk, fast, cached, or alternate entry point, compare its side effects (invalidation, hooks, audit, cleanup) against the existing path.
- **Suspension parity:** For every `await`/callback whose continuation writes shared state, list every operation that can run while suspended (same op restarted, disconnect, reset, cancel, retry) and verify a generation/ownership/cancellation check follows the boundary.
- **Case parity:** For any new enum/status member, check every `switch`/map/branch over its siblings.
- **Client parity:** When changing a shared mechanism (queue, cache, lock, retry policy, coalescing), check every client of that mechanism.
- **Loop writes:** Per-item persistent writes or external effects inside a loop without a transaction, batch, or resumable checkpoint.

## Lead Ledger & Evidence

Every lead from `state-leads.js` (or manual `git grep`) closes as one of:

- **Finding:** names **State**, **Event**, numbered **Sequence** with `path:line`, **Acting line** (`path:line`), **Consequence**, and **Fix**.
- **Cleared:** cites the exact `path:line` you read that blocks the sequence on every path.
- **Question:** concrete sequence where one step depends on unread code or an external contract (mark that step `assumed`).

Never clear a lead using these excuses:
- *"The UI disables the button"* (does not guard the handler/API/shortcut/retry).
- *"The timing is unlikely"* (networks, retries, and users hit it).
- *"Only one caller in this repo"* (exported APIs, retries, and second instances exist).
- *"A retry or reload recovers"* (unless you trace it and confirm no wrong value is read or side effect duplicated first).
- *"A test covers it"* (only clears if the test exercises that exact sequence).