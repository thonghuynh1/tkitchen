---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D32, D36, D37, D38, D40, D44, D46]
status: open
labels: [ready-for-human]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

Human smoke verification of Slice 3 on this machine (D46): follow the `README.md` Waiter judge host setup, run `tkitchen board` with the real Claude subscription via `pi-claude-bridge`, verify a live `@waiter` question gets a real waiter reply under the ping with `replied` and one `judge` Disposition, and verify that removing the login/model produces `not answered · no waiter on this host` with Retry.

Automated tests prove the router, outbox, caps, deadlines, Retry and UI with a scripted judge, and issue 20's probe proves the bridge in isolation, but only a hands-on run proves the full real-board + real-model experience end to end on this host.

## Implementation map

- Follow the **Waiter judge host setup** section in `README.md` (written in issue 20):
  1. Ensure `.env` has `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-opus-5-5` and `TKITCHEN_JUDGE_EXTENSIONS` pointing at `F:/MyWork/my-pi`'s account extension and `pi-claude-bridge`.
  2. Run `npm run build:web` and start `tkitchen board` (against a test `TKITCHEN_HOME` or the host's own home).
  3. Test with the login present, then restart without `TKITCHEN_JUDGE_MODEL` (or with the bridge profile unavailable) to verify the `no waiter on this host` path.

## Acceptance criteria

- [ ] A real `@waiter` question on a live card gets a real waiter answer under the ping
  - Run: Manual browser test on this machine against `tkitchen board` with `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-opus-5-5`
  - Test: HITL smoke
  - Expected:
    1. Post a couple of context messages on a card, then post `@waiter <question about the chat>`.
    2. Without reloading, the ping label moves `sending… → received → thinking… → replied`.
    3. A reply authored by `waiter` (with the `waiter` badge) appears under the ping and answers the question from the card's chat.
    4. In `kitchen.db`, there is one `judge` Disposition for the ping with `{ judgmentId, tokens, sessionFile }`, and the session file exists under `<kitchenHome>/sessions/judge/`.
    5. `tkitchen notices history` still runs cleanly and shows no judge rows.
  - Fails when: the waiter never answers, the answer ignores the chat, the reply is not under the ping, or `tkitchen notices` fails.
- [ ] Without a ready judge on this host, the ping shows `not answered · no waiter on this host` with Retry
  - Run: Restart `tkitchen board` with `TKITCHEN_JUDGE_MODEL` unset (or the bridge login removed) and post `@waiter hello?`
  - Test: HITL smoke
  - Expected:
    1. Board logs `waiter: no judge on this host (...)`.
    2. The ping shows `not answered · no waiter on this host` with a **Retry** button.
    3. Restoring the login/env (or restarting with it set) and clicking **Retry** gets the ping answered (`replied`).
  - Fails when: the board refuses to start, or the ping stays stuck in `received`/`thinking…`.

## Blocked by

- Local: `18-waiter-replies-look-right.md`
- Local: `20-real-pi-judge-and-host-setup.md`
