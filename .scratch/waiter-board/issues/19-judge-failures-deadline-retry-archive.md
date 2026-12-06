---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D37, D39, D44, D48]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

All failure, deadline, Retry, archive and shutdown paths of the judge, proven on real SQLite with a scripted judge and route tests:

- Deadlines (180 s) mark the session failed and pings `not answered · waiter timed out`, release the card hold, and call `abort()` without waiting, while keeping the host slot taken until the aborted session settles (or is disposed after 10 s). A late `decide` after the deadline or after the hold moved changes nothing.
- Model/SDK errors and `no-decide` failures mark the session `failed` and pings `not_answered` with a short reason, release the hold, and wake the router.
- `POST /v1/cards/:id/messages/:entryId/waiter-retry` handles both Retry branches: a `failed` letter re-queues delivery (`202 { ok: true, status: "sending" }`), a `not_answered` ping clears `ping_answer` + projection, re-checks `runner.check()`, and wakes the router (`202 { ok: true, status: "received" }`), and anything else returns `409 not retryable`.
- Archiving a card skips pending pings, aborts any running judge session on that card (`card archived`), and suppresses any unposted judgment (`post_result = 'suppressed'`).
- Graceful `router.stop()` aborts running sessions, waits at most 5 s, then calls `abandonRunning(sessionIds, now)` so the next start judges those pings again.

Covers **D37** (failures and Retry branches), **D39** (deadline, abort + host-slot rule, late-decide fence, 5 s shutdown drain), **D44** (Retry re-check), **D48** (archive before/during/after judging), **INV-011** (aborted session holds host slot), **INV-015**, and **PRG-003** across all fault paths.

Write the new DST oracles and anti-vacuity checks first (red), then implement until all seeds and tests pass.

## Implementation map

### Accepted decisions (carry verbatim)

- **D37** (failures and Retry):
  - Failure reasons projected onto `not_answered`:
    - NotReady → `no waiter on this host`
    - per-card cap reached → `waiter limit reached, try later`
    - chat too long → `chat too long for the waiter`
    - deadline exceeded → `waiter timed out`
    - `no-decide` after one nudge → `waiter gave no answer`
    - model/SDK error → `waiter error`
    - card archived while judging → `card archived` (no label broadcast needed on archived cards)
  - Retry reuses `POST /v1/cards/:id/messages/:entryId/waiter-retry`:
    - a `failed` letter re-queues delivery (`202 { ok: true, status: "sending" }`, as today);
    - a `not_answered` ping deletes its `ping_answer` row (`clearNotAnswered(triggerId)`), clears the `board.db` answer projection (`setAnswer(entryId, null, null)`), broadcasts `waiter_status` with the new `waiter_rev`, and wakes the router (`202 { ok: true, status: "received" }`);
    - anything else (`sending`, `received`, `thinking`, `replied`, unknown entry) → `409 not retryable`.
    - Every Retry bumps `waiter_rev`. A double-click on a `not_answered` ping succeeds once (`202 { ok: true, status: "received" }`) and the second call returns `409 not retryable`.
- **D39** (deadline, abort, host slot, shutdown):
  - Each session has an absolute `timeoutMs` deadline (`judge_session.deadline_at`, default 180 s) from start to `applyJudgment`.
  - On deadline expiry:
    1. First mark the session `failed` (`failure = "timed out"`) and its `judging` pings `not_answered` (`waiter timed out`) in one `kitchen.db` transaction (`failSession`), and release the card hold.
    2. Project `not_answered` labels.
    3. Call `abort()` on the session's `AbortController` **without** waiting on it.
    4. Keep the **host slot** taken until the aborted `runner.run` promise settles (idle), or for at most 10 s (grace period, on `Scheduler`), so two bridge sessions never overlap (`INV-011`). Once idle (or after the 10 s grace), free the host slot and wake the router.
  - Even if the deadline timer fires late, `applyJudgment` refuses `now > deadline_at`, so a late `decide` changes nothing (`INV-015`).
  - On `router.stop()`: stop scheduling new drains/timers, abort all running sessions, wait at most 5 s (on `Scheduler`) for them to settle, then call `store.abandonRunning(stillRunningSessionIds, clock.now())` so their `judging` rows are deleted and the next board start judges those pings again.
- **D44** (Retry re-check): when a member retries a `not_answered` ping and the router is currently NotReady, `retry()` (or the drain it wakes) calls `runner.check()` again before deciding whether to mark `not_answered` or start a session. If `check()` now returns Ready, the ping is judged; if still NotReady, it goes back to `not_answered` (`no waiter on this host`).
- **D48** (archive):
  - Archived cards are not judged: `eligiblePings()` / drain skips pings where `cards.isLive(cardId)` is false (no label change).
  - `router.cardArchived(cardId)`: if a session is running for `cardId`, mark it `failed` (`card archived`), release its card hold, and abort it without waiting (keeping the host slot until idle, same as deadline). If an unposted session exists for `cardId`, `outbox` marks it `post_result = 'suppressed'` (already handled when `replies.post` returns `"archived"`).

### Contracts (ledger "Slice 3 cut", carry verbatim)

- `JudgeRouter` methods filled in here (declared in issue 16):
  - `retry(cardId: string, entryId: string): Promise<"retried" | "not-retryable">`:
    - computes `triggerId = waiterPingId(cardId, entryId)` (or receives `triggerId` from the adapter — `waiterPingId` is in `modules/waiter/index.ts`, passed through the composition root so `judge` still never imports `waiter`);
    - calls `store.clearNotAnswered(triggerId)`; if false → `"not-retryable"`;
    - calls `labels.setAnswer(cardId, entryId, null, null)` (raises `waiter_rev` and broadcasts `received`);
    - if currently NotReady, clears the cached NotReady flag so the drain re-runs `runner.check()`;
    - calls `notify()` and returns `"retried"`.
  - `cardArchived(cardId: string): void`: aborts any running session on `cardId` (fail with `"card archived"`, release card hold, hold host slot until idle).
  - `stop(): Promise<void>`: aborts running sessions, waits ≤ 5 s, calls `store.abandonRunning(...)` for any that did not settle.
- `modules/board-http/lib/contract.ts` `BoardServerOptions` gains two optional hooks:
  - `retryJudgePing?: ((cardId: CardId, entryId: ChatEntryId) => Promise<"retried" | "not-retryable">) | undefined`
  - `onCardArchived?: ((cardId: CardId) => void) | undefined`
- `modules/board-http/lib/adapters/chat-routes.ts` (`waiter-retry` handler):
  1. First try `chat.retryWaiter(viewer, { cardId, entryId }, onRequeued)`.
     - If `forbidden` or `not-found` → `403` / `404`.
     - If `ok: true` → `202 { ok: true, status: "sending" }`.
  2. If `reason === "not-retryable"` and `retryJudgePing` is set:
     - verify access (`chat.checkAccess(viewer, cardId)`) and that the entry exists on the card;
     - call `await retryJudgePing(cardId, entryId)`;
     - if `"retried"` → `202 { ok: true, status: "received" }` (the label broadcast with the bumped `waiter_rev` already happened inside `JudgeLabels.setAnswer`);
     - else → `409 { ok: false, error: "not retryable" }`.
- `modules/board-http/lib/adapters/card-routes.ts` (`archiveCardReply`): after `cards.archiveCard` succeeds and `live` revokes access, call `onCardArchived?.(outcome.card.id)`.
- `modules/cli/lib/adapters/run.ts`: pass `retryJudgePing` (calling `router.retry`) and `onCardArchived` (calling `router.cardArchived`) to `startBoardServer`.

### Deterministic seams and DST harness (extending `sim/judge.sim.ts`)

Extend `sim/runner/judge-runner.ts` and `sim/judge.sim.ts` (built in issue 16) with:
- Scripted judge faults:
  - `error` (`{ ok: false, reason: "error", detail }`)
  - `no-decide` (`{ ok: false, reason: "no-decide", detail }`)
  - hang past `deadline_at` (both with `deadlineFires` before `judgeDecides` and with `deadlinePasses` before the timer fires so `judgeDecides` hits the `now > deadline_at` fence)
  - late `decide` after `abort()` (must be refused; host slot frees only once the aborted run settles)
  - `check()` toggling NotReady → Ready (Retry re-checks)
- Card archive actions: archive before judging, archive while a session runs, archive after judgment commit but before outbox post (`post_result = 'suppressed'`).
- Member Retry action on `not_answered` pings (including inside the per-card cap window, where it goes back to `not_answered` without creating a session row).
- Graceful shutdown (`router.stop()`) mid-session followed by reopen + `start()`.
- Oracles after every step (extending issue 16):
  - **INV-011** (strengthened): count both active and still-settling aborted sessions in the host slot table; assert `liveSessions <= maxParallel` and per-card `<= 1` at every step.
  - **INV-015**: assert no `judge_session` row has `status = 'applied'` with `ended_at > deadline_at`, and every `judged` `ping_answer` points to an `applied` session whose `ended_at <= deadline_at`.
  - **PRG-003**: unchanged quiescence oracle, now across all fault paths.
- Trace export (`DST_TRACE_OUT`): add the remaining `model/judge.mjs` actions: `deadlinePasses`, `judgeFails`, `deadlineFires`, `lateDecide`, `lateSessionEnds`, `outboxSuppresses`, `ownerArchivesCard`, `memberRetries0`, `memberRetries1`.

### Callers of changed symbols (from `git grep`, Base `ab279b0`)

- `modules/board-http/lib/contract.ts` (`BoardServerOptions`): **required edit** (add `retryJudgePing`, `onCardArchived`).
- `modules/board-http/lib/adapters/server.ts`: **required edit** (pass `retryJudgePing` to `routeChat`, `onCardArchived` to `routeCards`).
- `modules/board-http/lib/adapters/chat-routes.ts:224-241`: **required edit** (`waiter-retry` becomes async to await `retryJudgePing`, returns `status: "sending" | "received"`).
- `modules/board-http/lib/adapters/card-routes.ts:311-336,387`: **required edit** (accept and invoke `onCardArchived`).
- `modules/cli/lib/adapters/run.ts`: **required edit** (wire `retryJudgePing` and `onCardArchived` in `startBoardServer` options).
- `modules/chat/lib/service.ts:43-54` (`retryWaiter`): **unchanged** (still handles the `failed` letter branch); `checkAccess` (`:56`) is already public.
- `modules/board-http/tests/waiter-ping.test.ts:448-560`: **required edit** (add Retry `not_answered` branch + double-click + `409` tests; existing delivery-retry tests remain green).

### Mechanics left to implementer

Exact timer handle bookkeeping for the 10 s abort-dispose grace and 5 s shutdown drain, helper split inside `modules/judge/lib/`, and sim action weights.

## Acceptance criteria

- [x] Deadline expiry fails the session, frees the card hold, holds the host slot until idle, and refuses late `decide` (INV-011, INV-015)
  - Run: `npx vitest run modules/judge/tests/`
  - Test: `planned` → `router-faults.test.ts` → `deadline aborts, holds host slot until idle, and fences late decide`
  - Expected:
    - A session hangs past `timeoutMs`. When the deadline fires: `judge_session.status = 'failed'`, `ping_answer.state = 'not_answered'` (`waiter timed out`), `judge_hold` is empty, and `signal.aborted` is true.
    - While the aborted `runner.run` promise has not yet settled, a second card's ping stays `received` (host slot still held).
    - If the aborted session attempts a late `applyJudgment`, it returns `"refused"` with no writes.
    - Once the aborted promise settles (or 10 s elapses), the second card's session starts.
  - Fails when: the host slot frees before the aborted run settles, or a late `decide` writes a Disposition.
- [x] `decide` arriving after `deadline_at` but before the timer fires is refused (INV-015)
  - Test: `planned` → `router-faults.test.ts` → `applyJudgment refuses after deadline even before timer fires`
  - Expected: clock advances past `deadline_at` without firing the timer; the runner resolves with valid moves. `applyJudgment` returns `"refused"`, the session ends `failed` (`waiter timed out`), no reply is posted, and no Disposition is written.
  - Fails when: the router commits because the timer had not fired yet.
- [x] Model errors and `no-decide` mark pings `not answered` with the right reason
  - Test: `planned` → `router-faults.test.ts` → `runner error and no-decide mark not_answered`
  - Expected: `{ ok: false, reason: "error" }` → `not_answered` (`waiter error`); `{ ok: false, reason: "no-decide" }` → `not_answered` (`waiter gave no answer`); no Disposition; hold released; next card drains.
  - Fails when: a failed run leaves `judging` rows or leaks the hold/slot.
- [x] Archiving a card skips pending pings, aborts a running session, and suppresses unposted replies (D48)
  - Test: `planned` → `router-faults.test.ts` → `archive before, during, and after judging`
  - Expected:
    - Pending ping on an archived card: router skips it (no session row, no label change).
    - Running session when `cardArchived(cardId)` fires: session marked `failed` (`card archived`), `signal.aborted` true, card hold released, host slot held until idle.
    - Committed session whose card is archived before outbox posts: `replies.post` returns `"archived"`, session ends `post_result = 'suppressed'`, no waiter entry in `board.db`.
  - Fails when: an archived card gets a waiter entry or starts a new session.
- [x] Retry route branches cleanly between `sending`, `received` and `409`, and re-checks readiness (D37, D44)
  - Run: `npx vitest run modules/board-http/tests/waiter-ping.test.ts`
  - Test: existing `waiter-ping.test.ts` → add `waiter-retry handles not_answered, double-click, and NotReady re-check`
  - Expected:
    - On a `failed` letter: `202 { ok: true, status: "sending" }`.
    - On a `not_answered` ping: `202 { ok: true, status: "received" }`, `ping_answer` deleted, `waiter_rev` incremented, `waiter_status` frame sent, router woken.
    - Second click immediately after: `409 { ok: false, error: "not retryable" }`.
    - On `thinking`, `replied`, `received`, `sending`: `409`.
    - When `runner.check()` was NotReady and becomes Ready before Retry: Retry triggers `check()` again and the ping is judged.
  - Fails when: Retry creates a new Chat entry, returns `sending` for `not_answered`, or skips re-checking readiness.
- [x] Graceful `stop()` aborts running sessions, waits ≤ 5 s, and abandons unfinished ones (D39)
  - Test: `planned` → `router-faults.test.ts` → `stop aborts, waits up to 5 s, and abandons unfinished sessions`
  - Expected: with a session that ignores abort, `stop()` resolves at 5 s on the sim clock, calls `abandonRunning`, and deletes its `judging` row so the next `start()` judges the ping again.
  - Fails when: `stop()` hangs forever or leaves `judging` rows behind.
- [x] DST: full fault matrix holds INV-010..INV-015 and PRG-003 on real SQLite
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Test: `sim/judge.sim.ts` → extended suite covering all faults
  - Expected: 300 seeds, 0 violations; sim temp root empty afterwards. Coverage counters show hits for: error, no-decide, deadline expiry, deadline-before-timer, late decide after abort, cap reached + Retry inside window, archive before/during/after judging, NotReady → Ready Retry, and graceful stop.
  - Fails when: any oracle fails on any seed (replay with `DST_SEED=<n>`).
- [x] DST anti-vacuity catches the three new mutant guards from `model/judge-mutants.mjs`
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Test: `sim/judge.sim.ts` → `harness catches broken judge guards` (extended)
  - Expected: within the 300 seeds, each switch fails its invariant:
    - (g) free host slot on abort before the aborted session is idle → INV-011;
    - (h) skip `now > deadline_at` check in `applyJudgment` → INV-015;
    - (i) apply a late decide from an aborted session without the fence → INV-015.
  - Fails when: any broken guard passes all 300 seeds.
- [x] Full DST trace (all `judge.mjs` actions) conforms to the design model
  - Run: `DST_SEED=7 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-judge.jsonl npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`, then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/judge.mjs --trace .scratch/waiter-board/model/dst-trace-judge.jsonl`
  - Expected: exit 0; trace exercises failure/deadline/archive/retry steps in addition to issue 16's steps.
  - Fails when: any emitted step is rejected by `judge.mjs`.
- [x] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes.

## Blocked by

- Local: `16-judge-router-answers-pings.md`. It provides `JudgeRouter`, the ports, and `sim/judge.sim.ts`. Consumer: this issue fills in `retry`, `cardArchived`, `stop`, deadline/error handling, and extends `sim/judge.sim.ts`. Proof: `router-faults.test.ts` and `sim/judge.sim.ts`.
- Local: `17-board-runs-the-judge-live.md`. It provides the `runBoard` router composition. Consumer: this issue wires `retryJudgePing` and `onCardArchived` through `startBoardServer` in `run.ts`. Proof: `waiter-ping.test.ts` and `npm run verify`.
