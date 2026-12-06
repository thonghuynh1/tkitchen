---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D33, D38, D47]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

This issue makes `kitchen.db` hold the judge's truth. It adds the per-card hold, the judge sessions, and the one answer per ping, upgrading the file in place from `user_version` 1 to 2. Judge Dispositions are stored beside the git ones without changing `tkitchen notices` by one byte. `tkitchen board` refuses a second board on the same kitchen home. Covers **D33**, **D38** (store side), **D47**, and the store half of **INV-010** (a ping is judged at most once, and a judged ping stays judged).

## Implementation map

### Accepted decisions (carry verbatim)

- **D33**: the judge's state lives in `kitchen.db`, written through the existing owner `KitchenStore`. It shares the same connection, so a judgment and its Dispositions commit together.
  - Upgrade: `user_version` goes from 1 to 2 inside `KitchenStore`'s open, under `BEGIN IMMEDIATE`, idempotently. It runs at board boot on a connection opened with `busy_timeout = 5000`, with `BEGIN IMMEDIATE` inside the retry, so a board racing `serve` waits instead of exiting.
  - Tables added:
    - `judge_hold(card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)`
    - `judge_session(id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','applied','failed')), moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT CHECK (post_result IN ('posted','suppressed')), posted_at TEXT)`: one row per **actual** session start; cap rejections write none.
    - `ping_answer(trigger_id TEXT PRIMARY KEY REFERENCES event(id), card_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('judging','judged','not_answered')), session_id TEXT, reason TEXT)`: the per-ping truth. `judged` is final; only `not_answered` can go back (Retry deletes the row).
  - The judge writes through its own `KitchenStore` instance (busy 5000), not the Deliverer's zero-wait one.
- **D38**: an applied judgment writes, in the same transaction, one Disposition per judged ping, with these fields:
  - `consumer: "judge"`, `thread: "board:<card>"`, `filtered: false`
  - `outcome: "replied" | "escalated"`, `outcome_event_id: null`
  - `rule_id: "judge-v1"`, `policy_version: 1`, `handbacks: []`, `at: <ended_at>`
  - `meta: { judgmentId: <session id>, tokens, sessionFile }`

  `Disposition` becomes a union by consumer, and `parseDispositionMeta` parses by consumer. `listDispositions` takes a filter, and `getHistory` reads git (`notice`) consumers only, at the SQL read, so `tkitchen notices` stays byte-identical. Failed sessions write no Disposition.
- **D47**: one board per kitchen home. `FileLock` gains an optional lock file name, defaulting to `kitchen.lock`. `tkitchen board` takes `board.lock` in the kitchen home, so `serve` and a board can still run together, and a second board on the same home exits with a message.

### Contracts (ledger "Slice 3 cut", carry verbatim)

```ts
// modules/triggers/lib/judge-rows.ts (exported from modules/triggers/index.ts)
export type PingAnswerState = "judging" | "judged" | "not_answered";
export interface PingAnswerRow { triggerId: string; cardId: string; entryId: string; state: PingAnswerState; sessionId: string | null; reason: string | null; posted: boolean }
export interface JudgeSessionRow { id: string; cardId: string; status: "running" | "applied" | "failed"; movesJson: string | null; failure: string | null; sessionFile: string | null; tokens: number | null; startedAt: string; deadlineAt: string; endedAt: string | null; postResult: "posted" | "suppressed" | null; postedAt: string | null }
```

Contract amendment (captain-approved in the Issue 13 repair round): the exported `JudgeSessionRow` field is `postOutcome: "posted" | "suppressed" | null`, not `postResult` as originally specified above. The SQLite column remains `post_result`; issues 16 and 19 use `postOutcome`. No lint rule or baseline changed.

The new `KitchenStore` methods below each run as one `BEGIN IMMEDIATE` transaction, using the existing busy retry. `modules/judge/lib/contract.ts` declares `interface JudgeStore` with exactly these signatures. `triggers` never imports `judge`.

- `takeHold(cardId, token, at): boolean`: `INSERT OR IGNORE`. Returns true when `token` now holds the card.
- `releaseHold(cardId, token): void`: `DELETE … WHERE card_id = ? AND token = ?`.
- `startSession({ id, cardId, triggerIds, startedAt, deadlineAt }): void`: writes the session row as `running`, plus one `judging` `ping_answer` per trigger.
- `applyJudgment({ sessionId, token, movesJson, triggerIds, dispositions, tokens, sessionFile, now }): "applied" | "refused"`:
  - returns `"refused"`, with **no write at all**, when the hold token differs, the row is not `running`, or `now > deadline_at`;
  - otherwise marks the row `applied` (moves, tokens, `session_file`, `ended_at = now`), sets the pings to `judged`, inserts the Dispositions, and releases the hold.
- `failSession({ sessionId, token, failure, reason, endedAt }): void`: marks the row `failed` and moves its `judging` pings to `not_answered` with `reason`. It releases that token's hold.
- `markNotAnswered({ triggerIds, cardId, reason }): void`: writes `not_answered` rows with no session.
- `clearNotAnswered(triggerId): boolean`: deletes the row only when its state is `not_answered`.
- `eligiblePings(): BoardTrigger[]`: `source = 'board'` events with no `ping_answer` row, ordered by `seq`.
- `unpostedSessions(): JudgeSessionRow[]`: rows that are `applied` with `post_result IS NULL`.
- `markPosted(sessionId, result: "posted" | "suppressed", at): void`
- `startsSince(cardId, since): number`: counts `judge_session` rows with `started_at >= since`.
- `pingAnswers(): PingAnswerRow[]`: `entryId` comes from the event's meta. `posted` is true when the ping's session has `post_result = 'posted'`.
- `recoverAtStart(now): void`: deletes every hold, sets `running` rows to `failed` (`failure = 'board restarted'`), and deletes their `judging` rows.
- `abandonRunning(sessionIds, now): void`: the same writes as `recoverAtStart`, for the given running sessions only.

The Disposition union:

```ts
// modules/triggers/lib/disposition.ts
interface DispositionFields { eventId: string; thread: string; filtered: boolean; outcomeEventId: string | null; ruleId: string; policyVersion: number; handbacks: string[]; at: string }
export interface NoticeDisposition extends DispositionFields { consumer: "notice"; outcome: string; meta: { behindBy: number } }
export interface JudgeDisposition extends DispositionFields { consumer: "judge"; outcome: "replied" | "escalated"; meta: { judgmentId: string; tokens: number | null; sessionFile: string | null } }
export type Disposition = NoticeDisposition | JudgeDisposition;
```

- `parseDispositionMeta(consumer, text)`: an unknown consumer throws `bad disposition consumer`.
- `Store.listDispositions(filter?: { consumer: "notice" | "judge" })`.

The lock: `FileLock` constructor becomes `(home?: string, fileName = "kitchen.lock")`. `runBoard` takes `new FileLock(undefined, "board.lock")` before opening `board.db`. When the lock is held, it writes `board already running` (+ ` (pid N)` when known) to stderr and exits 1. It releases the lock on shutdown.

### Callers of changed symbols (from `git grep`, Base `ab279b0`)

- `KitchenStore` constructor (upgrade): every opener gains v2 on open. `run.ts` `boardChat` (`busyTimeoutMs: 0`, the Deliverer's instance) must still work: the upgrade runs on the first connection that opens the file. **Required edit**: `runBoard` opens the judge's `KitchenStore` (busy 5000) **before** building `boardChat`, so the upgrade never runs on the zero-wait connection. The `serve`, round and export openers stay **unchanged**: they upgrade on open, and readers ignore the new tables.
- `listDispositions`:
  - `modules/notices/lib/notices.ts:46` is a **required edit** → `listDispositions({ consumer: "notice" })`.
  - `sim/doubles/sim-store.ts:50` is a **required edit**: it passes the filter through.
  - `sim/faults/crash.ts:114` is a **required edit**: it passes the filter through.
  - `sim/world/world.ts:93`, `sim/scenarios/force-push-repeat.sim.ts:36` and `sim/serve.sim.ts:335` stay **unchanged**: there is no filter, and only notice rows exist there.
- `Disposition` type:
  - `modules/rounds/lib/round.ts:298-307` is a **required edit** if needed, so that it builds a `NoticeDisposition` (`consumer: "notice"` literal).
  - `modules/notices/lib/notices.ts:40-47` is a **required edit**: narrow to `NoticeDisposition` (`formatHistory` reads `meta.behindBy`).
  - `modules/triggers/lib/contract.ts:18-22` is a **required edit**.
- `parseDispositionMeta`: `store.ts:186`, `318` are **required edits**.
- `user_version` pins: `modules/triggers/tests/sqlite.test.ts:12,42` and `modules/triggers/tests/board-trigger.test.ts:125` are **required edits** → `2`.
- `FileLock`:
  - `run.ts:73` (`runServe`) and `run.ts:260` (`runRoundCommand`) stay **unchanged** (default name).
  - `modules/lock/tests/*` stay **unchanged**.
  - `runBoard` is a **required edit**.
- `modules/cli/tests/reflog-base.test.ts:126` stays **unchanged**: it reads the CLI's notices JSON, whose output does not change.

### Mechanics left to implementer

Index names, the private SQL helper layout (keep `store.ts` under 800 lines; a helper file in `modules/triggers/lib/adapters/` is fine), and the test file names.

## Acceptance criteria

- [ ] A v1 `kitchen.db` upgrades to v2 in place and keeps its rows
  - Run: `npx vitest run modules/triggers/tests/`
  - Test: `planned` → `judge-upgrade.test.ts` → `upgrades a v1 kitchen.db with events and dispositions`
  - Expected: a v1 fixture with 2 git events, 1 board event and 1 notice Disposition opens as `userVersion() === 2`. It has tables `judge_hold`, `judge_session`, `ping_answer`, and the same 3 events and 1 Disposition. Opening it again changes nothing.
  - Fails when: the upgrade drops or rewrites rows, or is not idempotent.
- [ ] Two processes upgrading at once both end on v2
  - Test: `planned` → `judge-upgrade.test.ts` → `two processes open a v1 file at once` (child processes, like `modules/lock/tests/fixtures/*`)
  - Expected: both exit 0, the file is v2, and every table exists once.
  - Fails when: the upgrade is not inside `BEGIN IMMEDIATE` with the busy retry.
- [ ] The hold is compare-and-set, and release checks the token
  - Run: `npx vitest run modules/judge/tests/`
  - Test: `planned` → `judge-store.test.ts` → `takeHold is CAS and releaseHold needs the token`
  - Expected: `takeHold(c, "a")` is true, then `takeHold(c, "b")` is false. `releaseHold(c, "b")` leaves `a` holding, and `releaseHold(c, "a")` frees the card.
  - Fails when: a second token takes a held card, or a wrong token releases it.
- [ ] A ping is judged once, and a judged ping stays judged (INV-010, store side)
  - Test: `planned` → `judge-store.test.ts` → `applyJudgment is fenced and once-only`
  - Expected:
    - `startSession` then `applyJudgment` returns `"applied"`, the pings become `judged`, there is one `judge` Disposition per ping with `meta { judgmentId, tokens, sessionFile }`, and the hold is gone.
    - A second `applyJudgment` for the same session returns `"refused"` and makes no change.
    - `clearNotAnswered` on a judged ping returns false and leaves the row `judged`.
  - Fails when: a second apply writes, or a judged row can be deleted.
- [ ] `applyJudgment` refuses a lost hold, a non-running row, or a passed deadline, with no partial write (INV-015, store side)
  - Test: `planned` → `judge-store.test.ts` → `applyJudgment refuses and writes nothing`
  - Expected: each of the following returns `"refused"`, and a snapshot of all three judge tables plus `disposition` is identical before and after:
    - (a) the hold was released and retaken by another token;
    - (b) the session was failed;
    - (c) `now` is 1 ms after `deadline_at` while the row is still `running`.
  - Fails when: any branch writes a Disposition or changes a `ping_answer` row.
- [ ] Recovery and failure paths leave the right rows
  - Test: `planned` → `judge-store.test.ts` → `failSession, markNotAnswered, recoverAtStart, abandonRunning`
  - Expected:
    - `failSession` sets `judging` pings to `not_answered` with its reason, and releases only its own token.
    - `recoverAtStart` empties `judge_hold`, sets `running` rows to `failed` (`board restarted`), and deletes their `judging` rows, so `eligiblePings()` lists those pings again. `judged` and `not_answered` rows are unchanged.
    - `startsSince` counts only session rows, so `markNotAnswered` adds none.
  - Fails when: a restart leaves a `judging` row or a hold behind.
- [ ] `tkitchen notices` is byte-identical with judge Dispositions present
  - Run: `npx vitest run modules/notices/tests/history-git-only.test.ts`
  - Test: existing `history-git-only.test.ts` → add `judge dispositions do not change history`
  - Expected: `formatHistory(getHistory(store))` is equal before and after inserting a board event plus a `judge` Disposition. `listDispositions()` returns both kinds, and `listDispositions({ consumer: "notice" })` returns only the notice one.
  - Fails when: `getHistory` reads judge rows, or decoding a judge row throws `bad disposition meta`.
- [ ] A second board on the same home refuses; `serve` still runs beside a board
  - Run: `npx vitest run modules/cli/tests/`
  - Test: `planned` → `board-lock.test.ts` → `second board on one home exits 1`
  - Expected: with `TKITCHEN_HOME` set to a temp folder (not the user's home), the first `tkitchen board` runs. A second one prints `board already running` and exits 1. `tkitchen serve --once`, or the round command, on the same home still takes `kitchen.lock`.
  - Fails when: the board uses `kitchen.lock`, or takes no lock.
- [ ] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes. `npm run seams` shows no `triggers → judge` edge.

## Blocked by

- Local: `12-probe-pi-sdk-and-bridge.md`. It creates `modules/judge/` (`lib/contract.ts`, `index.ts`, `adapters.ts`, `docs/MODULES.md` entry). Consumer: this issue adds `JudgeStore` to `modules/judge/lib/contract.ts`. Proof: `modules/judge/tests/judge-store.test.ts` imports `JudgeStore` from `modules/judge/index.ts` and passes a real `KitchenStore` where a `JudgeStore` is expected (a type check in the test).

## Independent QA

`verdict: fail` at `19bb6b0b9a27d44198bfceaaa29231e903e8f44d`. The full gate passed. Independent probes showed that one ping can persist two judge Dispositions, judge writes stop after the SQLite busy timeout without retry, and the exported row exposes `postOutcome` instead of the specified `postResult`.

Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-13-qa-19bb6b0/report.md`.

Repair-round recheck: `verdict: pass` at `8bb9cc16e2c746699aa6ad7b3f60fa26f6ef6ee7`. The previous commit reproduced both runtime failures; the repaired commit refused duplicate and wrong-card Dispositions without writing and acquired the judge hold after the competing writer exceeded SQLite's busy timeout. The posting field matches the amended contract. The isolated CLI, standalone gate and mailbox regression checks passed.

Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-13-qa-8bb9cc1/report.md`.
