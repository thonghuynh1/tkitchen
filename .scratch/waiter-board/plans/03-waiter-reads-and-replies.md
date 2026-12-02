# Plan: The waiter reads and replies (ticket 03, slice 3)
Status: consumed (TICKET_RESOLVED 2026-12-03)

Ticket: [03-waiter-reads-and-replies.md](../wayfinder/03-waiter-reads-and-replies.md). Map decisions relied on: map: D4 (observe mode), map: D8 (board per host), map: D17 (messages kept forever), map: D19–D30 (mailbox, Waiter ping, status label), map: D31 (the waiter is the card's judge). Evidence: [grounding.md](../grounding.md) "Ticket 03 delta" (GROUND-001..020). Check: [verification](03-waiter-reads-and-replies.verification.md).

## Intent

A member writes `@waiter <question>` on a card. Within seconds a judge session on the host reads the card's whole chat, word for word, and posts the answer as the waiter under the ping, live for every member. The ping's label goes `received → thinking… → replied`. When the judge cannot answer (no judge on this host, model error, timeout, cap, chat too long), the label says `not answered · <reason>` with Retry. A crash mid-session, or a second ping sent while the judge runs, still ends with each ping judged once.

For: the Host owner and their 1–5 friends on personal cards (map: D2), hosted on this home machine (one place hosts tkitchen and the board at a time; the second laptop may become that place later, ticket 05).

Success: the ticket's slice promise holds on a real board with the real model; the DST proves once-only judging, one judge per card, and no lost or doubled replies with a scripted judge.

Non-goals: plans, work rows, workers, `revise`/`rework`/`instruct` (plan runner trek); digest and `chat_search`; notifications; prompt-injection policy beyond typed moves and caps (plan runner 8.2); moving a card between hosts.

## Assumptions

- A-001: the user's Claude subscription may run the judge unattended (user, 2026-12-02). Confirmed; kept for the record.
- A-002: moved to wayfinder ticket 05 (hosting on the second laptop), D46.
- A-003: a bare SDK session that loads only my-pi's account extension and pi-claude-bridge resolves `claude-bridge-2/claude-opus-5-5`, with my-pi's code (built against Pi 1.5.2, GROUND-016) running under Pi 1.7.0. Runtime fact; Step 1 probes it, and D40 depends on Step 1. If the probe fails, stop and return to the user; no other provider is picked silently.

## Decisions

- D33 (root): the judge's state lives in **`kitchen.db`**, written through the existing owner `KitchenStore` (same connection, so a judgment and its Dispositions commit together), behind a `JudgeStore` port the new module `modules/judge/` defines. `user_version` 1 → 2 upgrade inside `KitchenStore`'s open, under `BEGIN IMMEDIATE`, idempotent; the upgrade runs at board boot on a connection opened with `busy_timeout = 5000`, with `BEGIN IMMEDIATE` inside the retry, so a board racing `serve` waits instead of exiting. The judge writes through its own `KitchenStore` instance (busy 5000), not the Deliverer's zero-wait one; judgment and Dispositions still share that one connection. Adding:
  `judge_hold(card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)`;
  `judge_session(id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','applied','failed')), moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT CHECK (post_result IN ('posted','suppressed')), posted_at TEXT)` — one row per **actual** session start (cap rejections write none);
  `ping_answer(trigger_id TEXT PRIMARY KEY REFERENCES event(id), card_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('judging','judged','not_answered')), session_id TEXT, reason TEXT)` — the per-ping truth. `judged` is final; only `not_answered` can go back (Retry deletes the row).
  — rationale: the Waiter ping is already in `kitchen.db`, so "judged once" is one file and one key; the plan runner puts its tables there too. — rejected: `board.db` (judgment and reply could share one transaction, but the Trigger and its judgment split across files and move again for the plan runner); a new connection in a separate adapter (cannot share `KitchenStore`'s transaction, GROUND-013). — evidence: GROUND-007, GROUND-013, verification F-032 — depends on: none
  - Settled by: choice
  - Decided: tables, upgrade, `JudgeStore` (`takeHold(cardId, token)` by `INSERT OR IGNORE`; `releaseHold(cardId, token)` deletes only its own token; `startSession`; `applyJudgment(sessionId, token, moves, dispositions, now)` one tx that refuses a lost hold, a non-`running` session, or `now > deadline_at`; `failSession`; `markNotAnswered(triggerIds, reason)`; `eligiblePings()`; `unpostedSessions()`; `startsSince(cardId, since)`; `recoverAtStart()`), existing tests that pin `user_version = 1` updated.
  - Left to the implementer: index names, `moves` JSON shape.

- D34: replies cross files through an outbox on the `judge_session` row. Order: `applyJudgment` commits moves + `ping_answer = judged` + Dispositions in `kitchen.db` → post each move to `board.db` as a waiter Chat entry with id `waiterReplyId(sessionId, moveIndex)` (sha256 hex prefix; an existing id is skipped) → set `post_result = 'posted'`, `posted_at`. A failed post or mark (e.g. `SQLITE_BUSY`) schedules one `Scheduler` retry at 1, 2, 4, 8 s (the Deliverer's first four delays), then every 30 s until it posts (a judge-outbox choice: unlike the Deliverer, the outbox never gives up, because the judgment is already committed); `recoverAtStart()` re-posts every `unposted` session. — rationale: WAL makes a two-file transaction non-atomic (GROUND-008); a fixed reply id makes re-posting harmless; the scheduled retry keeps PRG-003 true without a crash. — rejected: a general `effect` queue table (the tkitchen-v1 plan's design, not built; more than one kind of effect is not needed yet); posting before committing (a crash leaves a reply with no judgment, then a second reply). — evidence: GROUND-008, GROUND-003 — depends on: D33, D36
  - Settled by: choice
  - Decided: order, idempotent post, retry and start-up replay.

- D35: a `JudgeRouter` in `modules/judge/` decides when to judge. It enforces D39's caps and D34's retry timer. Wake points: (1) `Deliverer.onChange(…, "delivered")` calls `router.notify()`, which only sets a flag and schedules the drain on the next tick: it never throws back into the Deliverer, so a judge failure cannot change mail delivery (`CODING_STANDARDS.md` §2 commit → announce → wake; `ProcessCrash` still passes through, §1); (2) once at board start after `recoverAtStart()`; (3) when a judge session ends; (4) on Retry; (5) the outbox retry timer (D34). No polling. A drain reads `eligiblePings()` (board Triggers in `kitchen.db` with no `ping_answer` row, on cards that are not archived), groups by card, and for each card with no hold and within caps (D39) takes the hold, writes `judging`, and starts one session with all of that card's pending pings. Sessions are async and owned by the router (a slot per running session); the hold is released in `finally` with its token. — rationale: same event-driven shape as the Deliverer (map: D19), but the judge's async work and failures are kept outside the Deliverer's synchronous delivery loop. — rejected: hooking the judge straight into `Deliverer.runDue` (a judge throw would land in the delivery failure path, GROUND-014); polling `kitchen.db`; `serve` running the router (it does not hold `board.db`). — evidence: GROUND-001, GROUND-014 — depends on: D33, D34, D39
  - Settled by: choice
  - Decided: wake points, non-throwing notify, eligibility, batching per card, slot ownership.
  - Left to the implementer: drain loop flags.

- D36 (root): the waiter is a Chat entry author. `ChatAuthorId = UserId | "waiter"` with a guard `isChatAuthorId`; rows store `author_id = 'waiter'`, `author_login = 'waiter'`; `entryFromRow` accepts it; `letterFromRow` still requires a `UserId` (letters come from people). New store operation `appendWaiterEntry({ id, cardId, replyToId, text }) → { entry, inserted }` writes no Order slip and never a letter (`mentions_waiter = 0` always, so the waiter never pings itself). New `ChatService.postWaiterEntry` resolves `replyToId` by the one-level rule. The wire encoder `wireChatEntry` moves out of `chat-routes.ts` into the chat module (exported), and the composition root builds one `publishChatEntry(entry)` that broadcasts `message_created` to the card's current members; `BoardServerOptions` gains `publishChatEntry`, `server.ts` passes it to `routeChat`, and the router gets the same function, so a user post and a waiter reply fan out the same way (replayed posts publish only when `inserted`). The UI shows a "waiter" badge. — rationale: one chat list, one-level threads kept, live and catch-up for free. — rejected: a separate `waiter_reply` table (a second chat list for UI and catch-up); a fake GitHub user id (breaks "identified by `github:<numeric id>`"). — evidence: GROUND-002, GROUND-003, GROUND-004, GROUND-017 — depends on: none
  - Settled by: choice
  - Decided: author type, DB value, store op and result, encoder move, publisher, `CONTEXT.md` **Waiter reply**.
  - Left to the implementer: badge styling (shadcn `Badge`).

- D45: one outcome per ping in a batch. `decide` must carry exactly one move per ping of the session, each `to` a different ping: `reply { to, text }` or `escalate { to, reason }`. A ping that is itself a reply gets its answer in the same one-level thread (under the root), starting with `@<ping author login>` so it is clear which ping it answers. — rationale: the label of every ping then points at its own answer; no ping shows `replied` without one. — rejected: one answer for the whole batch under the newest ping, other pings labelled `replied` pointing at it (fewer lines, but "replied" without its own answer). — evidence: GROUND-003, verification F-004 — depends on: D36
  - Settled by: choice

- D32: v1 moves are `reply` and `escalate`. `escalate { to, reason }` posts a waiter Chat entry under the ping: `@<host owner login> <reason>`. The owner's login comes from `IdentityStore.getUser(ownerId)`; if the owner has never signed in, the entry says "Host owner" untagged. — rationale: lets the judge say "a person must choose" before plans exist. — rejected: `reply` only; a real notification (map "Not yet specified"). — evidence: plan runner 4.4, GROUND-018 — depends on: D36, D45
  - Settled by: choice
  - Decided: move union `JudgeMove`, validation in `decide` (D45 coverage; text 1–8000 chars), owner lookup port.

- D37: the ping's label grows to `sending | received | thinking | replied | not_answered` (`not_delivered` stays), with `reason` for `not_answered`. Truth: `ping_answer` in `kitchen.db`. Projection in `board.db`: `waiter_delivery.answer TEXT NULL CHECK (answer IN ('thinking','replied','not_answered'))`, `answer_reason TEXT`, `waiter_rev INTEGER NOT NULL DEFAULT 0` (upgrade in place like map: D29), written by the router after each change and rebuilt in `recoverAtStart()`. `waiter_rev` is the only revision: it increases on every letter or answer change (delivery, thinking, replied, not answered, Retry, rebuild) and is never reset, so it survives Retry and restarts (`kitchen.db` keeps none; Retry deletes the `ping_answer` row). `replied` is projected only after the outbox posted (`post_result = 'posted'`); a judged but unposted ping stays `thinking`. Wire status = `answer ?? waiterWireStatus(status)`; GET, POST and frames carry `{ status, reason?, rev }`; the browser keeps the higher `rev`, so a stale GET cannot undo a newer frame. `modules/chat/web.ts` (`parseWaiter`, all chat payloads), `modules/live/web.ts`, `src/app.tsx` and `src/lib/board-state.ts` learn the new statuses, reason and rev. Failures (no judge on this host, model or SDK error, 180 s timeout, no valid `decide` after one nudge, per-card cap, chat too long, card archived) mark the session `failed` and the pings `not_answered` with a short reason. Retry reuses `POST …/waiter-retry`: a `failed` letter re-queues delivery (`202 { status: "sending" }`, as today); a `not_answered` ping deletes its `ping_answer`, clears the projection, wakes the router (`202 { status: "received" }`); anything else `409 not retryable`. Every Retry bumps `waiter_rev`. — rationale: the label and Retry members already know (map: D24, D25). — rejected: automatic model retries (Pi already retries inside a run); `escalate` on failure (the judge never ran). — evidence: GROUND-004, GROUND-005, GROUND-015 — depends on: D33, D34, D35
  - Settled by: choice
  - Decided: statuses, reasons, projection + rev, Retry branches and bodies, browser parsing.
  - Left to the implementer: label copy and icons.

- D38: an applied judgment writes, in the same `kitchen.db` transaction, one Disposition per judged ping: `consumer: "judge"`, `thread: "board:<card>"`, `filtered: false`, `outcome: "replied" | "escalated"`, `outcome_event_id: null`, `rule_id: "judge-v1"`, `policy_version: 1`, `handbacks: []`, `at: <ended_at>`, `meta: { judgmentId: <session id>, tokens, sessionFile }` (the three the ticket names). `Disposition` becomes a union by consumer; `parseDispositionMeta` parses by consumer; `listDispositions` takes a filter and `getHistory` reads git consumers only at the SQL read, so `tkitchen notices` stays byte-identical. Failed sessions write no Disposition. — evidence: GROUND-006, GROUND-019 — depends on: D33, D32, D45
  - Settled by: choice
  - Decided: row mapping, per-consumer parser, read filter, callers updated (incl. `modules/cli/tests/reflog-base.test.ts`).

- D39 (root): caps in the router. **One judge session at a time per host** by default (`TKITCHEN_JUDGE_MAX_PARALLEL=1`), because pi-claude-bridge keeps process-wide session state (GROUND-020); raise it only after the Step 1 overlap probe passes. The router enforces these caps (D35). Per card: at most 10 actual session starts per rolling hour, counted from `judge_session.started_at` (rejections are not starts); over it, pings go `not_answered` ("waiter limit reached, try later"). Each session has an absolute 180 s deadline (`judge_session.deadline_at`) from start to `applyJudgment`; on expiry the router first marks the session `failed` and the pings `not_answered` in one tx, and releases the card hold, then calls `abort()` without waiting on it; the **host slot stays taken until the aborted session is idle** (or disposed after 10 s), so two bridge sessions never overlap; `applyJudgment` itself refuses `now > deadline_at`, so a late `decide` changes nothing even if the timer fires late. On board shutdown the router aborts running sessions, waits at most 5 s, then deletes their `judging` rows so the next start judges them again. Env: `TKITCHEN_JUDGE_MAX_PARALLEL`, `TKITCHEN_JUDGE_MAX_PER_HOUR`, `TKITCHEN_JUDGE_TIMEOUT_S`. — rationale: friends-scale load; a loop or spam is bounded; no slot is held forever. — rejected: no caps (plan runner 4.5 requires one); a daily token budget (no usage numbers yet). — evidence: GROUND-017, GROUND-020, verification F-024, F-026, F-033 — depends on: D33
  - Settled by: choice
  - Decided: numbers, counts, deadline and fence, shutdown drain.

- D40: tkitchen adds `@earendil-works/pi-coding-agent` at exactly `1.7.0` (dependency, `package-lock.json` committed) and `typebox` at exactly `1.3.27` (the SDK's own version, GROUND-009) because the `decide` schema imports it. The only files importing either are under `modules/judge/lib/adapters/` (`pi-judge.ts`), behind `JudgeRunner` (`check(): Promise<Ready | NotReady>`, `run(input, deadline): Promise<JudgeResult>`). Session: `createAgentSession({ cwd: kitchenHome(), tools: ["decide"], customTools: [decideTool], sessionManager: SessionManager.create(kitchenHome(), <kitchenHome>/sessions/judge), resourceLoader: <loader with no skills, prompt templates, context files or packages; extensions = TKITCHEN_JUDGE_EXTENSIONS only>, model })`, then `bindExtensions({})`. The `tools` allowlist alone does not drop MCP tools (GROUND-021); MCP stays out because the loader loads no MCP extension (a bare SDK session has none, Pi `docs/sdk.md` "Codemode and MCP"), and Step 1 proves the only tool Claude Code receives is `decide`. Model is **required and explicit**: `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-opus-5-5` on this host; no fallback to Pi's default. `check()` passes only when that model resolves and its bridge profile reports ready, without a prompt; otherwise NotReady with the reason. The system prompt is the judge guide `modules/judge/lib/guide.md`. Session files are kept in `~/.tkitchen/sessions/judge/` like chat (map: D17), local only. — rationale: reach the user's subscription (A-001) without loading tstack, herdr, cursor or MCP into the board process. — rejected: Pi's default loader (loads every package); `pi -p` child process (plan runner 5.2); importing from the global Pi install (breaks on Pi updates). — evidence: GROUND-009, GROUND-010, GROUND-016 — depends on: Step 1 (A-003)
  - Settled by: choice (pin and subscription confirmed by the user; the loader and readiness rules are this plan's)
  - Decided: dependencies and pins, import boundary, port, session options, required model, readiness rule, transcript location.
  - Left to the implementer: how the readiness check reads the bridge profile (Step 1 picks it).

- D41: the judge's only tool is `decide({ moves })`; `next_actions`, `plan_load`, `chat_search` wait for the plan runner. `decide` validates (D32, D45); a valid call is recorded and the session ends; an invalid call returns the error so the model can call again within the deadline. If the run ends without a valid `decide`, one follow-up ("call decide now"), then fail. A second valid `decide` is ignored. — depends on: D40, D32, D45
  - Settled by: choice

- D42: a pure `buildJudgePrompt({ guide, card, entries, pings, owner })` in fixed order: guide, plan (`none yet`), the **whole** chat word for word (seq, author login or `waiter`, time, reply-to, text, each wrapped as untrusted data), then the new pings and the legal moves. No truncation: if the estimate (chars / 4) exceeds the model's context window minus 20k, the pings go `not_answered` ("chat too long for the waiter"). — evidence: plan runner 4.4 (order), ticket K-context (whole chat) — depends on: D36, D32, D45, D35
  - Settled by: precedent (plan runner 4.4) for the order; choice for the too-long rule

- D43: verification profile stays `model+dst`. A new `model/judge.mjs` couples the judge to delivery by letting each ping reach `kitchen.db` at any moment, also while a session runs and around crashes (the mailbox itself stays proven by `mailbox.mjs`, INV-005..009); one crash hits sessions, holds, outbox and wake together. It covers holds and tokens, the host slot, batching, the decide fence including a deadline that passes before its timer fires, the outbox with its retry timer, Retry, the cap, crash and start recovery (shutdown takes the same path), and archive while judging. Kept abstract on purpose (written at the top of `judge.mjs`): one move per ping (a unit test checks the validation), the cap as a count, and progress as reachability; the DST adds a quiescence oracle for lost timers and wakes. `waiter-board.mjs` runs slice 1, the mailbox and the judge in turn, sealing each terminal part so the next is explored once; `waiter-board-mutants.mjs` adds the judge mutants; the ledger lists the new ids so `--ledger` checks them. The DST drives real SQLite per seed (map: D27) with a `ScriptedJudgeRunner` (answers, invalid then valid `decide`, errors, hangs past the deadline, no `decide`, late `decide` after abort, two `decide`s) and crash points `after-hold`, `after-session-start`, `after-judgment-commit`, `after-reply-post`, `before-mark-posted`, plus `SQLITE_BUSY` bursts on the outbox. Each issue carries its own seeds (map: D28). — evidence: GROUND-011, verification F-021 — depends on: D33, D34, D35, D37, D39, D41, D44
  - Settled by: choice (coupled model) on precedent (`sim/waiter.sim.ts`)

- D44: each host judges its own board (map: D8). At board start the router calls `runner.check()`. NotReady → log `waiter: no judge on this host (<reason>)`, and every eligible ping goes `not_answered` ("no waiter on this host"); Retry runs `check()` again first. — evidence: plan runner 4.1 — depends on: D35, D37, D40
  - Settled by: choice

- D46 (user: Option B): the slice is accepted on **this machine**: a real `@waiter` gets a real answer here, and with the login removed the ping shows `not answered · no waiter on this host`. One place hosts tkitchen and the board at a time; the user may move the host and board to the second laptop later, which is wayfinder ticket 05. The repo still ships a host setup section in `README.md` (Pi 1.7.0, my-pi checkout path, Claude login, `TKITCHEN_JUDGE_*` env). — rejected: acceptance on both machines in this slice. — evidence: user answers 2026-12-03, verification F-016 — depends on: D40, D44
  - Settled by: choice

- D47: one board per kitchen home. `FileLock` gains an optional lock file name (default stays `kitchen.lock`, GROUND-022); `tkitchen board` takes `board.lock` in the kitchen home, so `serve` and a board still run together, and a second board on the same home exits with a message. Together with D33's token-checked release, a starting board cannot clear another live board's hold. — rejected: owner-aware leases with fencing (more state for a case we forbid). — evidence: GROUND-018 (`FileLock`), map parked idea "two boards on one board.db" — depends on: D33
  - Settled by: choice

- D48: archived cards are not judged. The router skips pings on archived cards (no label change: nobody can see the card); a running session whose card is archived is aborted and failed ("card archived"); a committed judgment whose card was archived before posting ends `post_result = 'suppressed'` (kept in `kitchen.db`, never posted). `postWaiterEntry` refuses an archived card. — rejected: posting into the archived card anyway (rows are kept, but nobody can reach them, `CONTEXT.md` "Archived card"). — evidence: GROUND-019, verification F-029 — depends on: D34, D35, D36
  - Settled by: choice

## Invariants (for the model and DST)

- INV-010 (D33): a Waiter ping is judged at most once, and a judged ping stays judged. — Harm: the waiter answers the same ping twice.
- INV-011 (D33, D35, D39, D47): at most one judge session runs per card, and while an aborted session still runs upstream no other session starts on the host. — Harm: two answers race and contradict, or two bridge sessions overlap in one process.
- INV-012 (D34): each judgment move posts at most one Chat entry, across crashes, retries and re-posts. — Harm: duplicate waiter replies.
- INV-013 (D36): a waiter-authored Chat entry never has a mailbox letter. — Harm: the waiter pings itself in a loop.
- INV-014 (D34, D37): a ping labelled `replied` has a judged `ping_answer` and its reply entry exists in `board.db`. — Harm: the label says answered but no answer shows.
- INV-015 (D39, D41): a `decide` after the deadline or after the hold moved changes nothing. — Harm: a late answer lands after `not answered` or beside a newer judge's answer.
- PRG-003 (D34, D35, D37, D39): while the board runs, every ping in `kitchen.db` on a live card can still end `replied` or `not_answered`. — Harm: a ping thinks forever. The model proves "can still end" (reachability); "does end on every schedule" (a lost outbox timer, a lost wake) is a DST oracle: at quiescence with the board up and no crash pending, every ping on a live card is final.

## Steps

### Step 1 — Probe the Pi SDK and the bridge in tkitchen
- Touches: `package.json`, `package-lock.json` (Pi 1.7.0, typebox 1.3.27); `modules/judge/lib/adapters/pi-judge.ts` (new, probe form); `scripts/judge-probe.ts` (new; `node --env-file-if-exists=.env scripts/judge-probe.ts`).
- Change: start sessions with D40's options on this host; record resolved provider/model, `getActiveToolNames()`, the tool names Claude Code receives through the bridge, whether Claude Code loads any setting sources, first text, first valid `decide`, final reply time and tokens on a short chat and on a ~43k-token chat; run two overlapping sessions (one aborted mid-run, the other finishing a `decide` tool call); try `check()` with the login present and absent.
- Done when: the numbers are in the ledger; the model is `claude-bridge-2/claude-opus-5-5`, the only tool on both sides is `decide`, `check()` tells ready from not ready without a prompt. If any of these fail, stop and take it to the user (A-003). `npm run verify` passes.

### Step 2 — Judge store, upgrade, coupled model
- Touches: `modules/judge/` (new: `lib/contract.ts`, `index.ts`, `adapters.ts`, `tests/`); `modules/triggers/lib/adapters/store.ts` → `KitchenStore` (upgrade to `user_version` 2, `JudgeStore` methods, Disposition union and read filter); `modules/triggers/lib/disposition.ts`; `modules/notices/lib/notices.ts` → `getHistory`; root `index.ts`; `.scratch/waiter-board/model/judge.mjs`, `mailbox.mjs`, `waiter-board.mjs`, `waiter-board-mutants.mjs`.
- Change: D33, D38 store side, D47 lock.
- Done when: model PASS (0 violations, 0 deadlocks, every mutant killed, ledger ids all modeled); store tests cover hold CAS and token release, once-only `judged`, upgrade of a v1 `kitchen.db` keeping its rows, two processes upgrading at once, judge Disposition round-trip; `modules/notices/tests/history-git-only.test.ts` with a judge Disposition stays byte-identical.

### Step 3 — Tracer bullet: ping → scripted judge → live answer
- Touches: `modules/judge/lib/router.ts`, `lib/prompt.ts`, `lib/moves.ts` (new); `modules/chat/lib/contract.ts` → `ChatAuthorId`, `appendWaiterEntry`; `modules/chat/lib/service.ts` → `postWaiterEntry`; `modules/chat/lib/adapters/sqlite-store.ts` → `entryFromRow`, `answer` columns; `modules/chat/lib/wire.ts` (new, `wireChatEntry` moved); `modules/board-http/lib/adapters/chat-routes.ts`; `modules/live/web.ts` (new statuses, reason, rev); `modules/cli/lib/adapters/run.ts` → `boardChat`, `runBoard` (router, publisher, lock, start recovery, shutdown); `src/app.tsx`, `src/lib/board-state.ts`, `src/lib/board-api.ts` (statuses and rev; plain text label); `sim/judge.sim.ts`, `sim/runner/judge-runner.ts` (new).
- Also touches: `modules/chat/web.ts` → `parseWaiter` (statuses, reason, rev on every chat payload); `modules/board-http/lib/contract.ts` → `BoardServerOptions.publishChatEntry`, `lib/adapters/server.ts` → `routeChat` call; `modules/lock/lib/adapters/lock-file.ts` → `FileLock` file name; `src/components/card-chat-panel.tsx` → plain-text labels for the new statuses (styling in Step 4).
- Change: `@waiter` → delivered → router → scripted judge → judgment → waiter reply under the ping → `replied`, live in the browser and after catch-up.
- Done when: crash seeds at every named point pass INV-010..015 and PRG-003, the sim temp root is empty, and a web e2e (sibling of `modules/board-http/tests/web-e2e.test.ts:590`) shows `thinking → replied` live, after reconnect, and with a stale GET arriving after the frame.

### Step 4 — Waiter replies look right
- Touches: `src/components/card-chat-panel.tsx` (badge, label styling, reason, Retry), `CONTEXT.md` (Waiter reply).
- Done when: e2e shows the badge, every label, and `not answered · <reason> · Retry`.

### Step 5 — Failures, caps, deadline, Retry, archive, no judge
- Touches: `modules/judge/lib/router.ts`; `modules/chat/lib/service.ts` → `retryWaiter`; `chat-routes.ts` retry route; `src/lib/board-api.ts` retry result.
- Change: D37 failures and Retry, D39, D44, D48.
- Done when: seeds for error, hang past deadline, invalid then valid `decide`, no `decide`, late and double `decide`, cap reached (incl. Retry inside the window), archive before judging, while judging and before posting, `SQLITE_BUSY` on the outbox, `check()` failing, shutdown mid-session all pass INV-010..015 and PRG-003; route tests pin both Retry branches and a double click (sibling: `modules/board-http/tests/waiter-ping.test.ts`).

### Step 6 — Real Pi judge
- Touches: `modules/judge/lib/adapters/pi-judge.ts` (final), `modules/judge/lib/guide.md` (new), `run.ts` env wiring, `README.md` (host setup).
- Change: D40, D41 with the real SDK.
- Done when: `scripts/judge-probe.ts` runs the real judge on a fixture card and returns valid moves; adapter tests (with a fake session) cover deadline abort, nudge, and late-result fence.

### Step 7 — Hands-on smoke on this machine (HITL)
- Done when: on this machine, following the README host setup, a real card goes `@waiter question` → answer under the ping, label `replied`, one `judge` Disposition; and, with the login removed, `not answered · no waiter on this host`.

## Tests

- Moves, coverage rule, prompt order and too-long rule — `modules/judge/tests/*.test.ts` (pure) — `npm test`
- Store: hold CAS, token release, once-only, upgrade v1 → v2, concurrent upgrade, Disposition union — `modules/judge/tests/`, `modules/triggers/tests/sqlite.test.ts`, `board-trigger.test.ts` (update their v1 pins) — `npm test`
- Notices byte-identical with judge Dispositions — `modules/notices/tests/history-git-only.test.ts` — `npm test`
- Waiter author round-trip, no letter, reply id idempotence, archived refusal — `modules/chat/tests/waiter-letter.test.ts` sibling — `npm test`
- Live: statuses, reason, rev, stale GET vs frame, reconnect — `modules/board-http/tests/web-e2e.test.ts` — `npm test`
- Retry branches — `modules/board-http/tests/waiter-ping.test.ts` — `npm test`
- INV-010..015, PRG-003 under crash, busy and judge faults — `sim/judge.sim.ts` — `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
- Model — `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/waiter-board.mjs --ledger .scratch/waiter-board/ledger.md --mutants .scratch/waiter-board/model/waiter-board-mutants.mjs`
- SDK and bridge facts — `scripts/judge-probe.ts` (Step 1, Step 6)
- Left untested automatically: answer quality and the real bridge beyond the probe (Step 7 HITL); prompt injection (plan runner 8.2).

## Risks

- Contract changes: `ChatEntry.authorId` widens (store, wire, web); `waiter.status` gains `thinking`, `replied`, `not_answered` plus `reason` and `rev`; Retry response gains `received`; `Disposition` becomes a union; `listDispositions` gains a filter.
- Schema: `kitchen.db` `user_version` 2 (three tables); `board.db` `waiter_delivery` gains three columns. Both upgrade in place; no data dropped. An **older** tkitchen binary breaks on a `kitchen.db` holding judge Dispositions: its `notices` decodes every Disposition and throws `bad disposition meta` (GROUND-006). Every process on a host (board, `serve`, `notices`) must run this build; README says so.
- `tkitchen board` now refuses a second board on the same kitchen home (D47); `serve` is unaffected (separate lock file).
- Pi 1.7.0 and pi-claude-bridge change often, and my-pi is built against Pi 1.5.2; the pin, the single importing folder and Step 1 bound it.
- Friends' chat goes to the model provider, and judge transcripts stay on the host (D40), like chat itself.
- Rollout: this machine only; moving the host to the second laptop is ticket 05.

## Out of scope

- Plan store, `nextActions`, work rows, dispatcher, workers, PR watcher: plan runner trek (`.scratch/plan-runner/`).
- Digest, `chat_search`, notifications, aiNho import of judge sessions, exporting board rows (map: D22).
- Bordering open work: issue 06 (HITL tunnel smoke), unaffected.

## Size
deliveries=1 modules=10 (judge new; chat, waiter, triggers, notices, live, board-http, cli, identities, lock) plus `src/`, `sim/`, `scripts/`, model; contract=y
