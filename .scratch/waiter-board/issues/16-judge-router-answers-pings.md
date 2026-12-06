---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D32, D34, D35, D38, D42, D43, D44, D45]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

The tracer bullet of the judge, proven on real SQLite with a scripted judge:

- A Waiter ping in `kitchen.db` wakes the `JudgeRouter`.
- The router takes the card's hold, marks the pings `thinking`, and runs one session with every pending ping of that card.
- It commits the judgment, posts one waiter reply under each ping through an outbox with fixed ids, and only then labels the ping `replied`.
- This holds across crashes at every named point, `SQLITE_BUSY` on the reply posts, and pings that arrive while a session runs.

This issue builds `sim/judge.sim.ts`, which issue 19 extends. Covers **D32**, **D34**, **D35**, **D38** (write side), **D42**, **D43**, **D44** (readiness at start), **D45**, **INV-010**, **INV-011** (hold and host slot without abort), **INV-012**, **INV-014** and **PRG-003**. **INV-013** is re-asserted as a DST oracle.

Write the DST oracles first and watch them fail (red), then build until the seeds pass.

## Implementation map

### Accepted decisions (carry verbatim)

- **D35**: a `JudgeRouter` in `modules/judge/` decides when to judge. It enforces D39's caps and D34's retry timer.
  - Wake points:
    1. `Deliverer.onChange(…, "delivered")` calls `router.notify()`. `notify()` only sets a flag and schedules the drain on the next tick; it never throws back into the Deliverer, so a judge failure cannot change mail delivery (`CODING_STANDARDS.md` §2: commit → announce → wake; `ProcessCrash` still passes through, §1).
    2. Once at board start, after `recoverAtStart()`.
    3. When a judge session ends.
    4. On Retry.
    5. When the outbox retry timer fires (D34).

    No polling.
  - Drain: read `eligiblePings()` (board Triggers in `kitchen.db` with no `ping_answer` row, on cards that are not archived) and group them by card. For each card with no hold and within the caps (D39), take the hold, write `judging`, and start one session with all of that card's pending pings.
  - Ownership: sessions are async and owned by the router, one slot per running session. The hold is released in `finally` with its token.
- **D34**: replies cross files through an outbox on the `judge_session` row, in this order:
  1. `applyJudgment` commits the moves, `ping_answer = judged` and the Dispositions in `kitchen.db`.
  2. Each move is posted to `board.db` as a waiter Chat entry with id `waiterReplyId(sessionId, moveIndex)`; an existing id is skipped.
  3. The session gets `post_result = 'posted'` and `posted_at`.

  A failed post or mark (e.g. `SQLITE_BUSY`) schedules one `Scheduler` retry at 1, 2, 4 and 8 s, then every 30 s until it posts. The outbox never gives up, because the judgment is already committed. `recoverAtStart()` re-posts every `unposted` session.
- **D45**: one outcome per ping in a batch. `decide` must carry exactly one move per ping of the session, each `to` a different ping: `reply { to, text }` or `escalate { to, reason }`. A ping that is itself a reply gets its answer in the same one-level thread (under the root), starting with `@<ping author login>`.
- **D32**: v1 moves are `reply` and `escalate`. `escalate { to, reason }` posts a waiter Chat entry under the ping: `@<host owner login> <reason>`. The owner's login comes from `IdentityStore.getUser(ownerId)`; if the owner has never signed in, the entry says "Host owner", untagged.
- **D42**: a pure `buildJudgePrompt({ guide, card, entries, pings, owner })` builds the prompt in a fixed order:
  1. the guide;
  2. the plan (`none yet`);
  3. the **whole** chat word for word: seq, author login or `waiter`, time, reply-to and text, each wrapped as untrusted data;
  4. the new pings and the legal moves.

  There is no truncation. If the estimate (chars / 4) exceeds the model's context window minus 20k, the pings go `not_answered` (`chat too long for the waiter`).
- **D37** (the projection part this issue drives): `replied` is projected only after the outbox has posted (`post_result = 'posted'`). A judged but unposted ping stays `thinking`.
- **D38** (write side): one `judge` Disposition per judged ping in the `applyJudgment` transaction. `outcome` is `"replied"` or `"escalated"` by move kind, and `meta` is `{ judgmentId: sessionId, tokens, sessionFile }`.
- **D44**: at board start, the router calls `runner.check()`. On NotReady it logs `waiter: no judge on this host (<reason>)`, and every eligible ping goes `not_answered` (`no waiter on this host`). Retry re-checks; that part is issue 19.
- **D39** (the parts this issue needs): at most `maxParallel` live sessions on the host (default 1). A per-card start cap counts `judge_session.started_at` within the last hour; over the cap, pings go `not_answered` (`waiter limit reached, try later`). Deadlines and abort are issue 19. Here every session gets `deadline_at = startedAt + timeoutMs`, and `applyJudgment` is passed `now`.
- **D43**: the DST drives real SQLite per seed, with a `ScriptedJudgeRunner` and these crash points:
  - `after-hold`
  - `after-session-start`
  - `after-judgment-commit`
  - `after-reply-post`
  - `before-mark-posted`

  It adds `SQLITE_BUSY` bursts on the outbox. Each issue carries its own seeds.

### Contracts (ledger "Slice 3 cut", carry verbatim)

- Moves: `JudgeMove` (issue 12). `validateMoves(moves, pingSeqs): { ok: true } | { ok: false; error: string }` in `modules/judge/lib/moves.ts`. The rules:
  - exactly one move per ping seq;
  - no `to` outside `pingSeqs`, and no duplicate `to`;
  - `text` and `reason` are 1–8000 characters after trim.
- Reply text and place: every waiter entry for a ping goes under `ping.replyToId ?? ping.id`.
  - `reply` posts `text`, prefixed `@<ping author login> ` when the ping is itself a reply.
  - `escalate` posts `@<owner login> <reason>`, or `Host owner: <reason>` when `owner.login()` is null.
- Ids: session id = hold token = one `Ids.next()`. `waiterReplyId(sessionId, moveIndex)` is the first 32 hex characters of `sha256("judge-reply\0" + sessionId + "\0" + moveIndex)`, in `modules/judge/lib/reply-id.ts` (`node:crypto` is allowed in pure lib).
- Router ports (`modules/judge/lib/contract.ts`):
  ```ts
  export interface JudgeLabels { setAnswer(cardId: string, entryId: string, answer: "thinking" | "replied" | "not_answered" | null, reason: string | null): void }
  export interface JudgeReplies { post(input: { id: string; cardId: string; replyToId: string | null; text: string }): "posted" | "archived" } // throws on storage errors
  export interface JudgeCards { isLive(cardId: string): boolean }
  export interface JudgeChatLine { entryId: string; seq: number; authorLogin: string; at: string; replyToId: string | null; text: string }
  export interface JudgeChat { lines(cardId: string): JudgeChatLine[] }
  export interface JudgeOwner { login(): string | null }
  export interface JudgeCaps { maxParallel: number; maxPerHour: number; timeoutMs: number }
  ```
  `JudgeRouter` deps are `{ store: JudgeStore, runner: JudgeRunner, labels, replies, cards, chat, owner, clock: Clock, scheduler: Scheduler, ids: Ids, caps: JudgeCaps, guide: string }`. Its methods:
  - `notify(): void`, which never throws;
  - `start(): Promise<void>`, which runs `store.recoverAtStart` → rebuild every label from `pingAnswers()` → `runner.check()` → replay `unpostedSessions()` → drain;
  - `retry`, `cardArchived` and `stop`, which are declared here but filled in by issue 19. Until then, `stop()` only stops the drain and timers.
- Label rebuild from `pingAnswers()`:
  - no row → `null`;
  - `judged` and `posted` → `replied`;
  - `judged` and not posted → `thinking`;
  - `not_answered` → `not_answered` with its reason.

  Each rebuild calls `labels.setAnswer`, which raises the rev (issue 15).
- Outbox suppress (D48 part used here): when `replies.post` returns `"archived"`, it calls `markPosted(sessionId, "suppressed")` and sets no label.

### Deterministic seams and DST harness (new; extended by issue 19)

- Files: `sim/runner/judge-runner.ts` and `sim/judge.sim.ts`, run by `vitest.sim.config.ts`.
  - Seeds come from `DST_SEEDS` (default 300) or `DST_SEED`.
  - Randomness uses the seeded PRNG from `sim/world/rng.ts`, and time uses the sim clock and sim `Scheduler` (reuse `sim/runner/waiter-runner.ts`'s pattern).
- Each seed:
  - `mkdtemp` under `join(tmpdir(), "tkitchen-judge-sim")`.
  - Real `SqliteCardStore` + `SqliteChatStore` (`board.db`) and a real `KitchenStore` (`kitchen.db`, busy 5000).
  - The real `Deliverer` from slice 2, with `onChange` → `router.notify()`.
  - `JudgeReplies` and `JudgeLabels` adapters over the real `SqliteChatStore`/`ChatService.postWaiterEntry`, wrapped by a `BusyReplies` fault that throws an `SQLITE_BUSY`-like error while a scheduled burst is on.
  - A `ScriptedJudgeRunner` whose `run` returns, after a seeded delay on the sim scheduler, valid moves for exactly the given `pingSeqs`.
- Crashes: `CrashInjector.crossing(label)` (`sim/faults/crash.ts`) at the five named points. A crash closes every handle, reopens the same files, builds a new router and deliverer, and calls `router.start()` and `deliverer.wake()`.
- Actions per step: a member posts `@waiter` (also mid-session and as a reply to a ping), delivery runs, the scripted judge settles, busy bursts start and stop, a crash happens, and timers advance.
- Oracles after every step, reading the real files:
  - **INV-010**: each trigger id has at most one `judge` Disposition, and a `judged` `ping_answer` row never leaves `judged`. The harness remembers every judged trigger.
  - **INV-011**: at most one router-owned live session per card, and at most `maxParallel` per host. Read it from the router's slot table, exposed to the sim through a test-only accessor.
  - **INV-012**: for every session and move index, `SELECT count(*) FROM messages WHERE id = waiterReplyId(...)` ≤ 1, and every ping has at most one waiter entry answering it.
  - **INV-013**: every `messages` row with `author_id = 'waiter'` has no `waiter_delivery` row.
  - **INV-014**: every `waiter_delivery.answer = 'replied'` has a `judged` `ping_answer` and its reply entry present.
  - **PRG-003**, as a quiescence oracle: when the sim reaches a state with the board up, no crash pending, no busy burst, the sim scheduler drained and the deliverer idle, every ping on a live card has a final label (`replied` or `not_answered`).
- `finally`: close all handles and `rmSync(dir, { recursive: true, force: true })`. After the sweep, assert that the sim root has no entries.
- Trace: with `DST_TRACE_OUT=<file>`, write one JSON line per step `{ action, state }`, using the action names and state fields of `.scratch/waiter-board/model/judge.mjs`. The actions this issue produces are `pingArrives0`, `pingArrives1`, `routerStartsSession`, `routerCapReached`, `routerIdle`, `judgeDecides`, `outboxPosts`, `outboxMarks`, `outboxBusy`, `outboxTimerFires`, `boardCrashes` and `boardStarts`; issue 19 adds the rest. Use a trace mode that keeps the model's bounds: one card, two pings, a cap of 2 starts, 1 crash, `maxParallel = 1`.

### Callers of changed symbols

- `Deliverer` is **unchanged**: the router hooks in through the existing `onChange` at the composition sites (sim here; `run.ts` in issue 17).
- `KitchenStore` judge methods (issue 13) are consumed here, not changed.
- `ChatService.postWaiterEntry` (issue 14) and `SqliteChatStore.setAnswer` / `waiterLabel` (issue 15) are consumed here, not changed.

### Mechanics left to implementer

The drain loop flags, the file split inside `modules/judge/lib/` (`router.ts`, `prompt.ts`, `moves.ts`, `reply-id.ts`), the prompt's exact wrapper markup, the sim action weights, and the trace projection helper.

## Acceptance criteria

- [x] Moves validation follows D45 and D32
  - Run: `npx vitest run modules/judge/tests/`
  - Test: `planned` → `moves.test.ts` → `validateMoves needs one move per ping`
  - Expected: for pings `[4, 7]`:
    - `[reply 4, escalate 7]` → ok;
    - `[reply 4]` → error;
    - `[reply 4, reply 4]` → error;
    - `[reply 4, reply 9]` → error;
    - `[reply 4, reply 7 with "   " text]` → error;
    - 8001 characters → error.
  - Fails when: a batch answer that covers one ping passes.
- [x] The prompt is in fixed order, holds the whole chat, and the too-long rule triggers
  - Test: `planned` → `prompt.test.ts` → `buildJudgePrompt order and too-long`
  - Expected:
    - The guide comes first, then `none yet`, then every chat line in seq order with login/`waiter`, time, reply-to and text, each inside the untrusted-data wrapper, then the pings and the moves.
    - A 120-line chat keeps all 120 lines.
    - A chat whose chars / 4 > `contextWindow - 20000` returns the too-long result, not a truncated prompt.
  - Fails when: any line is dropped or reordered.
- [x] Tracer: one ping → `thinking` → one reply under it → `replied` (real SQLite, scripted judge)
  - Test: `planned` → `router.test.ts` → `answers one ping end to end`
  - Expected:
    - `@waiter what is next?` is delivered, and `router.notify()` runs.
    - Then `waiter_delivery.answer` reads `thinking` while the scripted run is pending.
    - After it settles: one waiter entry with id `waiterReplyId(session, 0)` under the ping, text = the scripted reply; one `judge` Disposition with `outcome: "replied"`; `post_result = 'posted'`; and the label is `replied` with a higher rev.
  - Fails when: `replied` is set before the post, or the reply is not under the ping.
- [x] Escalate posts to the Host owner
  - Test: `planned` → `router.test.ts` → `escalate tags the owner, or says Host owner`
  - Expected: with the owner login `alice`, the reply text is `@alice <reason>` and the Disposition outcome is `escalated`. With `owner.login()` null, it is `Host owner: <reason>`.
  - Fails when: the owner is not tagged, or the outcome stays `replied`.
- [x] Pings arriving mid-session are batched into the next session, one answer each
  - Test: `planned` → `router.test.ts` → `second ping waits for the hold, then is judged once`
  - Expected: ping A's session is running when ping B arrives. B stays `received` until A's session ends, then one new session judges B alone. A and B each have exactly one waiter reply, and 2 `judge_session` rows exist.
  - Fails when: B starts a second session on the card while A's runs, or A is judged twice.
- [x] `notify()` never throws into the Deliverer
  - Test: `planned` → `router.test.ts` → `notify swallows judge failures but not crashes`
  - Expected:
    - With a `JudgeStore` whose `eligiblePings` throws an `Error`, `notify()` returns, and the Deliverer's letter still ends `delivered`.
    - With a `ProcessCrash` thrown from the same place, the crash reaches the sim's crash handler (`CODING_STANDARDS.md` §1).
  - Fails when: a judge error marks the letter failed, or a `ProcessCrash` is swallowed.
- [x] No judge on this host: start marks eligible pings `not answered · no waiter on this host`
  - Test: `planned` → `router.test.ts` → `not ready at start`
  - Expected: with a runner whose `check()` returns `{ ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" }`, `start()` logs `waiter: no judge on this host (TKITCHEN_JUDGE_MODEL is not set)`. Each eligible ping gets `ping_answer` `not_answered` with `no waiter on this host` and the matching label. No `judge_session` row is written.
  - Fails when: a session starts without a ready check, or pings stay `received`.
- [x] Cap at start: the 11th start in an hour on one card goes not answered
  - Test: `planned` → `router.test.ts` → `per-card start cap`
  - Expected: with `maxPerHour = 10` and 10 `judge_session` rows started within the last hour on card C, a new ping on C gets `not_answered` `waiter limit reached, try later` and no new session row. A ping on card D is judged.
  - Fails when: the cap counts rejections or other cards.
- [x] DST: crash and busy seeds hold INV-010, INV-011, INV-012, INV-013, INV-014 and PRG-003 on real SQLite
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Test: `planned` → `sim/judge.sim.ts` → `judge DST holds INV-010..014 and PRG-003 across crashes and busy posts`
  - Expected: 300 seeds, 0 violations. Coverage counters show each of the five crash points hit at least once, at least one busy burst on the outbox, and at least one mid-session ping.
  - Fails when: any oracle breaks on any seed (replay with `DST_SEED=<n>`).
- [x] DST catches each guard being broken (anti-vacuity, from `model/judge-mutants.mjs`)
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Test: `planned` → `sim/judge.sim.ts` → `harness catches broken judge guards`
  - Expected: with a test-only switch each, every break fails within the 300 seeds:
    - (a) start a session without the hold or slot → INV-011;
    - (b) start-up recovery deletes `judged` rows of unposted sessions → INV-010;
    - (c) post replies with fresh ids → INV-012;
    - (d) post the waiter reply through `appendEntry` → INV-013;
    - (e) project `replied` at commit, before the post → INV-014;
    - (f) start-up keeps `judging` rows → PRG-003.
  - Fails when: a broken guard passes every seed.
- [x] DST cleans up after itself
  - Run: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Expected: afterwards, `join(tmpdir(), "tkitchen-judge-sim")` is empty or absent. That includes after the anti-vacuity seeds that fail on purpose.
  - Fails when: any temp folder, `-wal` or `-shm` file is left behind.
- [x] The DST trace conforms to the design model
  - Run: `DST_SEED=7 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-judge.jsonl npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`, then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/judge.mjs --trace .scratch/waiter-board/model/dst-trace-judge.jsonl`
  - Expected: exit 0. Every step is a legal `judge.mjs` transition and holds every INV.
  - Fails when: the code takes a step the model forbids.
- [x] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes. `npm run seams` shows `judge` importing none of `chat`, `waiter`, `live`, `board-http`.

## Independent QA

Verdict: **fail** on `92c86ea3449474bd91e99902e2fd599af55d82ef`. The full repo gate, SQLite tracer, and bounded model checks passed. Independent probes found a stranded hold after ordinary session-start failure, a `not_answered` write after stop, a scheduler throw consuming a delivery attempt, and a prompt rendered out of sequence for reversed input. No source files were edited. See `C:/Hackathon/tkitchen/.verification-evidence/qa-16-92c86ea/verdict.md` for each criterion and the raw transcripts.

Repair re-review verdict: **fail** on `173ac9466d79a71c681579974419c003fda26625`. All four previous findings passed on the repair. Two fresh SQLite probes failed: a transient `thinking` label-write error stranded a hold with no runner or live slot, and NotReady startup wrote `not_answered` for a ping on an archived card. The 300-seed sweep, seed-7 model replay, and seams passed. Both standalone `npm run verify` runs stopped at the web e2e browser-start timeout; the cause of that timeout was not established. See `C:/Hackathon/tkitchen/.verification-evidence/qa-16-173ac94/verdict.md` for criterion verdicts and command output.

Next repair re-review verdict: **fail** on `ae42bf2925f22f2f829f2e824b3764a306a0e4a3`. The stranded-hold and archived NotReady answer probes now pass. Moving `thinking` before durable session creation introduced a regression: if `startSession` fails, the card shows `thinking` with no session, hold, or answer row until another wake. The prior commit kept the ping `received` in the same test. The isolated full `npm run verify` gate passed with system Chrome selected through `CHROME_PATH`. See `C:/Hackathon/tkitchen/.verification-evidence/qa-16-ae42bf2/verdict.md` for raw evidence.

Latest repair re-review verdict: **fail** on `8deddf7d45b5bdf37de4e9de10ca47fa00e96a1e`. The prior single `startSession` failure now leaves the ping `received`. A two-ping batch still leaves one ping `thinking` after a real board.db write lock blocks the second projection and both cleanup writes. After the lock clears, there is no session, hold, answer row, or runner call until another wake. This batch failure also reproduces on the previous commit. The standalone full `npm run verify` passed. See `C:/Hackathon/tkitchen/.verification-evidence/qa-16-8deddf7/verdict.md`.

Pinned repair re-review verdict: **fail** on `6739396ddffb2a515e52afa66aa5fe677e37d41f`. Both earlier faults reproduced before the repair; at HEAD, the injected start failure and real SQLite write lock both recovered without another notify. Fresh lint, all 42 judge tests, and all four seed-7 model traces passed. Two `pnpm run check` runs failed at the same CLI test timeout, and two standalone 300-seed sweeps stopped at Windows temp cleanup errors and left directories. These failures block acceptance; their cause was not established. See `F:/MyWork/tkitchen/.verification-evidence/qa-16-6739396/verdict.md`. No source files were edited.

Repair re-review verdict: **pass** on `f8e0eff29a61f875912c07234e8abc3e23722dc1`. Both faults reproduced on the pre-fix revision and recovered at HEAD without another notify. Fresh lint and all 42 judge tests passed. The 300-seed judge sweep had zero violations, caught the guard breaks, and left no judge sim directories; all four seed-7 traces matched the model. The proven full `pnpm run check` replayed at the exact reviewed commit and passed. See `F:/MyWork/tkitchen/.verification-evidence/qa-16-f8e0eff/verdict.md`. No source files were edited.

## Blocked by

- Local: `13-judge-store-in-kitchen-db.md`. It provides `JudgeStore` on `KitchenStore`, `judge-rows.ts` and the `JudgeDisposition` type. Consumer: `JudgeRouter` deps `store`. Proof: `router.test.ts` builds the router on a real `KitchenStore` file and reads `ping_answer` and `disposition` back through SQL.
- Local: `14-waiter-reply-entries.md`. It provides `ChatService.postWaiterEntry` → `{ entry, inserted }` and the `"archived"` refusal. Consumer: the `JudgeReplies.post` adapter in the sim. Proof: the tracer AC reads the waiter entry back from `messages` with `author_id = 'waiter'`.
- Local: `15-waiter-label-reason-and-rev.md`. It provides `SqliteChatStore.setAnswer` / `waiterLabel` and the rev rule. Consumer: the `JudgeLabels.setAnswer` adapter in the sim. Proof: the tracer AC asserts the label's status and a rising rev from `waiterLabel`.
- Local: `12-probe-pi-sdk-and-bridge.md`. It provides the `JudgeRunner`, `JudgeMove`, `JudgeResult` and `JudgeReadiness` types. Consumer: `ScriptedJudgeRunner implements JudgeRunner`. Proof: typecheck in `npm run verify`.
