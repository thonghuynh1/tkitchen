---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D35, D36, D37, D39]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

`tkitchen board` runs the judge. The composition root builds the `JudgeRouter` with real stores, the shared `publishChatEntry`, the label broadcaster and the Deliverer's `delivered` wake. It starts the router after the server is up and stops it on shutdown. Members see `thinking… → replied` and the waiter's answer under the ping, live and after reconnect. The runner is chosen from the environment: the real Pi runner arrives in issue 20, so until then `runBoard` uses a NotReady runner. A scripted runner proves the live path. Covers the wiring of **D35** (wake points 1–3), the publisher reuse of **D36**, the live part of **D37**, and the env caps of **D39**.

## Implementation map

### Accepted decisions (carry verbatim)

- **D35** wake points wired here:
  1. `Deliverer.onChange(…, "delivered")` calls `router.notify()`, after the existing label broadcast.
  2. Once at board start, after `recoverAtStart()`, via `router.start()`.
  3. When a judge session ends (inside the router, issue 16).

  `serve` does not run the router; it does not hold `board.db`.
- **D36**: the composition root builds one `publishChatEntry(entry)`. A user post and a waiter reply fan out the same way, and replayed posts publish only when `inserted`.
- **D39** env: `TKITCHEN_JUDGE_MAX_PARALLEL` (default 1), `TKITCHEN_JUDGE_MAX_PER_HOUR` (default 10), `TKITCHEN_JUDGE_TIMEOUT_S` (default 180). A value that is not a positive integer falls back to the default, with one log line naming the variable.
- **D33** (connection rule from issue 13): the judge's `KitchenStore` (busy 5000) is opened **before** the Deliverer's zero-wait one, so the v2 upgrade never runs on the zero-wait connection.

### Contracts (ledger "Slice 3 cut", carry verbatim)

- The adapters in `run.ts` (or a `modules/cli/lib/adapters/board-judge.ts` it calls):
  - `JudgeReplies.post` → `chat.postWaiterEntry(...)`:
    - `{ ok: true, inserted: true }` → call `publishChatEntry(entry)`, then return `"posted"`;
    - `inserted: false` → return `"posted"` without publishing;
    - `reason: "archived"` or `"not-found"` → return `"archived"`;
    - storage errors throw.
  - `JudgeLabels.setAnswer` → `chatStore.setAnswer(...)`, then `live.broadcast(cards.listMemberIds(cardId), "waiter_status", { cardId, entryId, ...chatStore.waiterLabel(entryId) })`.
  - `JudgeCards.isLive` → the card exists and `archivedAt === null`.
  - `JudgeChat.lines` → `chatStore.listEntriesAfter(cardId, 0)` mapped to `JudgeChatLine`. `replyToId` stays an id, and the prompt shows the root's seq.
  - `JudgeOwner.login` → `identityStore.getUser(ownerId)?.login ?? null`.
- Runner choice: when `TKITCHEN_JUDGE_MODEL` is unset → `NotReadyJudgeRunner("TKITCHEN_JUDGE_MODEL is not set")` (in `modules/judge/lib/`, pure). When it is set → the `PiJudgeRunner` from `modules/judge/adapters.ts`, whose final form lands in issue 20.
- The composition function that `runBoard` uses takes the runner as a parameter, and is reachable by cli tests through `modules/cli/adapters.ts`. The test passes a scripted runner; production passes the env choice.
- Shutdown order: stop signal → `router.stop()` → `deliverer.stop()` → `board.close()` → close the stores → release `board.lock`.

### Callers of changed symbols (from `git grep`, Base `ab279b0`)

- `boardChat` (`run.ts:142-185`) is a **required edit**: it gains the router, adapters and runner. `runBoard` (`run.ts:204-254`) is a **required edit**: open order, `router.start()` after `deliverer.wake()`, and shutdown.
- `Deliverer.onChange` in `run.ts:170` is a **required edit**: call `router.notify()` for `delivered`.
- `startBoardServer` (`modules/board-http/lib/adapters/server.ts:86`) stays **unchanged**. It already takes `publishChatEntry` (issue 14).
- `modules/board-http/tests/web-e2e.test.ts` builds its own Deliverer (`:432`). **Required edit** for the new test only: build the router the same way through the cli composition function.

### Mechanics left to implementer

The file split in cli adapters, and the env parser helper.

## Acceptance criteria

- [ ] Real composition: a `@waiter` post on a running board ends with the waiter's answer under it, live
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: existing `web-e2e.test.ts` → add `waiter answers live: thinking then replied`
  - Expected:
    - The board is started through the cli composition with a scripted runner whose `run` waits for a test gate. `TKITCHEN_HOME` is a temp folder.
    - A member posts `@waiter what next?`. The page shows `thinking…` while the gate is closed.
    - After the gate opens, the waiter entry with author `waiter` appears under the ping, and the label shows `replied`, without a reload.
  - Fails when: `onChange` does not call `notify()`, the router is not started, or the reply is published through a second path (two frames).
- [ ] After reconnect, catch-up shows the same answer and label
  - Test: same file → `waiter answer survives reconnect`
  - Expected: the stream is dropped before the gate opens and reconnected after. `GET ?after=<seq>` brings the waiter entry, and the label `replied` at the frame's rev.
  - Fails when: the reconnecting client shows `thinking` or misses the reply.
- [ ] A board restart replays an unposted judgment once
  - Run: `npx vitest run modules/cli/tests/`
  - Test: `planned` → `board-judge.test.ts` → `restart posts an unposted judgment exactly once`
  - Expected: `kitchen.db` is seeded with an `applied` session whose `post_result IS NULL`, and its ping is `judged`. Starting the composed board posts exactly one waiter entry with `waiterReplyId(session, 0)`, sets `post_result = 'posted'`, and labels the ping `replied`. A second restart adds nothing.
  - Fails when: `router.start()` is not called, or recovery re-judges the ping.
- [ ] Without `TKITCHEN_JUDGE_MODEL`, a real board shows `not answered · no waiter on this host`
  - Test: `planned` → `board-judge.test.ts` → `no model set means no waiter on this host`
  - Expected: the composed board starts with the env runner choice and `TKITCHEN_JUDGE_MODEL` unset. After a `@waiter` post is delivered, the label is `not_answered` with reason `no waiter on this host`. The log has `waiter: no judge on this host (TKITCHEN_JUDGE_MODEL is not set)`.
  - Fails when: the env choice is skipped, or the board crashes.
- [ ] Env caps are read, and bad values fall back with a log line
  - Test: `planned` → `board-judge.test.ts` → `judge caps from env`
  - Expected:
    - `TKITCHEN_JUDGE_MAX_PER_HOUR=2` makes the 3rd start on a card in an hour go `waiter limit reached, try later`.
    - `TKITCHEN_JUDGE_TIMEOUT_S=abc` logs one line naming the variable and uses 180.
    - Unset values use 1 / 10 / 180.
  - Fails when: a bad value crashes the board or is used as NaN.
- [ ] Shutdown stops the router before the stores close
  - Test: `planned` → `board-judge.test.ts` → `shutdown order`
  - Expected: with a scripted run in flight, a stop signal resolves `runBoard` with 0 and no `database is not open` error. `board.lock` is released.
  - Fails when: a store closes while the router still writes.
- [ ] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes.

## Blocked by

- Local: `16-judge-router-answers-pings.md`. It provides `JudgeRouter` (`notify`, `start`, `stop`), the router ports and `NotReady` handling at start. Consumer: the cli composition. Proof: the e2e ACs above run the real router through the real board server.
- Local: `13-judge-store-in-kitchen-db.md`. It provides `board.lock` in `runBoard` and the v2 upgrade. Consumer: the open order in `runBoard`. Proof: `shutdown order` releases `board.lock`, and the restart AC reads v2 tables.
