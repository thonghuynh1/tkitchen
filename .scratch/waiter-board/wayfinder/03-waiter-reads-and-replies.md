# The waiter reads and replies

Type: grilling
Status: resolved
Blocked by:

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md).

## Settled by the plan runner (2026-12-02)

The plan runner (`my-home/docs/plan-runner/current-stack-plan.md`, commits `ea7ae3c`, `a0a057d`) makes the `@waiter` of a card its **judge**. That answers most of what this ticket first asked. Recorded as D31 in the ledger.

- **Which agent (was: plain Pi, aiLau or a durable Pi).** A fresh Pi session per judgment event, run inside the tkitchen host process through the Pi SDK (`createAgentSession` with `noTools` and `customTools`), session file in `~/.tkitchen/sessions/judge/`. No aiLau, no pi-durable, no container (plan 4.4, 5.1, 5.2, 8.7).
- **Context (K-context).** The whole card chat, word for word, in a fixed prompt order: judge guide, then plan (none yet in this slice), then chat, then the new Waiter pings. Past about 60k tokens the judge writes a digest and later judges use `chat_search` for older detail (plan 4.4). Our largest real thread is about 43k tokens, so v1 can ship without the digest.
- **Reply (K-reply).** One final message, not streamed. The judge ends with one `decide` call holding typed moves; a `reply` move posts text to the card chat. The session then ends ("decide and exit").
- **Memory.** None. The store is the memory; every judge reads it fresh.
- **One judge per card.** A hold with compare-and-set. Pings that arrive while the card's judge runs wait and go to the next session together. Different cards run in parallel, up to a cap (plan 4.4).
- **Crash safety.** A hold with no live session is released at host start and its pings are judged again. `decide` is one transaction, and a unique Trigger index on the judgment row means a ping is judged once (plan 4.4).
- **Untrusted text.** Chat is untrusted. Typed moves bound the damage, and caps bound the volume. The plan defers a fuller prompt-injection policy until after its phase 4 (plan 8.2).
- **D4 still holds.** With only `reply` (and `escalate`) as legal moves, the judge is observe mode. Plan moves (`revise`, `rework`, work rows) come with the plan runner, not this ticket.

## Question

What is left to decide before the reply-only judge can be cut as slice 3:

1. **Moves in v1.** `reply` only, or `reply` + `escalate` (tag the Host owner with a reason)? Recommend both: `escalate` is how the judge says "a person must choose" without a plan.
2. **Where the hold and the judgment row live** before the plan runner's `plans` module exists. Recommend a `judgment` table and a per-card hold in `kitchen.db`, keyed by Thread `board:<card>`, so the plan runner's `plan.judge_hold` replaces it later without moving data between files.
3. **How the router hears of a ping.** The plan says "on each new Trigger". Slice 2's deliverer runs inside `tkitchen board` and writes the ping, so recommend: the deliverer wakes the router after it marks a letter delivered, plus one scan at board start for pings with no judgment. No polling, matching D19.
4. **The waiter as a chat author.** `ChatEntry.authorId` is a `UserId` (`github:<id>`) today. How a waiter reply is authored and shown, and where it attaches: as a one-level reply under the ping (user, 2026-12-02 comment below). When one session answers several batched pings, which one it replies under.
5. **Status after `received`.** Add `replied` to `waiter.status` (D25). What members see while the judge runs (`thinking…`?), and when the session fails (no Pi login on the host, model error, cap reached): a `not answered` status with Retry, like D24, or an `escalate`?
6. **Disposition.** What the ping's Trigger Disposition records: the judgment row id, tokens, and the session file path.
7. **Caps.** Judge sessions per card per hour, and parallel cards. Plan 4.5 puts the cap in the router; pick the numbers.

## Resolution (2026-12-03)

Resolved in [ledger.md](../ledger.md) (section "Ticket: The waiter reads and replies", D32–D48; INV-010..INV-015, PRG-003; final model check PASS) from the drafted plan [plans/03-waiter-reads-and-replies.md](../plans/03-waiter-reads-and-replies.md):

1. **Moves in v1 (D32):** `reply` and `escalate`; escalate tags the Host owner by login, or says "Host owner" if they never signed in.
2. **Where the hold and judgment live (D33, D34):** `kitchen.db` v2 through `KitchenStore`: `judge_hold`, `judge_session`, `ping_answer` (a primary key on the ping, so it is judged once). Replies reach `board.db` through an outbox with fixed reply ids.
3. **How the router hears of a ping (D35):** the Deliverer's "delivered" calls a non-throwing `notify()`; also board start, session end, Retry and the outbox timer. No polling.
4. **The waiter as a chat author (D36, D45):** ordinary Chat entries with author `waiter` (**Waiter reply** in `CONTEXT.md`), never a letter; exactly one answer per ping, under it.
5. **Status after received (D37, D44):** `thinking…` → `replied` (only after the post), or `not answered · <reason>` + Retry (no judge on this host, error, timeout, cap, chat too long).
6. **Disposition (D38):** one `judge` Disposition per ping with `{ judgmentId, tokens, sessionFile }`; `notices` stays git-only.
7. **Caps (D39):** one session per host at a time, 10 starts per card per rolling hour, 180 s deadline (env settings).

Also: Pi SDK 1.7.0 pinned, a bare loader with only the bridge, an explicit model, `decide` the only tool (D40, D41); the whole chat, never truncated (D42); one board per kitchen home (D47); archived cards not judged (D48). Accepted on this machine; hosting on the second laptop is [05](05-host-on-the-second-laptop.md) (D46).

## Slice when resolved

A member writes `@waiter <question>`; within seconds a judge session on the host reads the card's chat and posts one answer as the waiter, under the ping, live for every member; the ping shows `replied`, and its Trigger Disposition records the judgment. A crash mid-session, or a second ping sent while the judge runs, still ends with each ping judged once.

## After this ticket

This slice is the reply-only start of the plan runner's phase 1 (`modules/judge`, router station, hold, crash safety, batching). The plan runner continues as its own trek in `tkitchen/.scratch/plan-runner/` (plan section 9): plans, work rows, dispatcher, workers, PR loop.

## Comments

- 2026-12-02 (from ticket 02 grill, user): the waiter should answer in the card: a ping can be just a question, and the answer appears as the waiter's reply under the ping. Ticket 02 ships the placeholder `ChatEntry.waiter.status` (`sending | received | not_delivered`) + `waiter_status` live frame (D25); this ticket adds `replied`, the waiter as a chat author, and the answer itself.
- 2026-12-02 (plan runner alignment): question rewritten after `my-home/docs/plan-runner/current-stack-plan.md` chose a fresh judge per event and dropped pi-durable. The old question was: whole thread or since the last `@waiter`, a size cap, untrusted text as ids and summaries (K-context); the reply as a `waiter` member, final or streamed (K-reply); which agent runs it (plain Pi, aiLau, durable Pi).

## Slice outcomes

### Slice 3 — The waiter answers on the card

- Cut: 2026-12-03
- Base: `F:/MyWork/tkitchen @ ab279b0d4531fd2fce1c7333d4d60c352dc78298` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md` from the trek session)
- Delivery status: Planned — implementation and `/indicate` pending
- Intent: Let any member ask `@waiter <question>` on a card and get an answer from the host's own judge session, reading the whole card chat, posted as the waiter right under the ping, live for every member, with clear failure reasons and Retry when the judge cannot answer.
- Expected end result: On a running `tkitchen board` on this machine, a `@waiter` ping moves `sending… → received → thinking… → replied` live and after reconnect, a Waiter reply with a `waiter` badge appears under the ping, one `judge` Disposition is saved in `kitchen.db`, and failures (no judge on this host, error, timeout, cap, chat too long) show `not answered · <reason> · Retry`.
- In this slice:
  - Pi SDK `1.7.0` + `typebox` `1.3.27` probe and bare-loader `PiJudgeRunner` (`decide`-only tool, `reply` + `escalate`, 1 nudge, transcripts in `~/.tkitchen/sessions/judge/`).
  - `kitchen.db` v1 → v2 in-place upgrade (`judge_hold`, `judge_session`, `ping_answer`), `JudgeDisposition` union with git-only `tkitchen notices`, and `board.lock` (one board per kitchen home).
  - Waiter-authored Chat entries (`author_id = 'waiter'`, no letter, one-level reply flattening, archived refusal) through shared `publishChatEntry`, plus `waiter` badge in UI.
  - `board.db` label projection (`answer`, `answer_reason`, never-reset `waiter_rev`), higher-rev browser merge, and styled labels + Retry UI.
  - `JudgeRouter` with per-card hold, host slot (`maxParallel=1`), per-card hourly cap (`10/hr`), 180 s deadline + abort-until-idle + late-decide fence, idempotent outbox with scheduled retry and start-up replay, archive handling, Retry `not_answered` branch with readiness re-check, and 5 s graceful shutdown.
  - Real-SQLite DST (`sim/judge.sim.ts`) + model trace conformance (`model/judge.mjs`), `README.md` host setup, and hands-on smoke on this machine (HITL).
- Not in this slice:
  - Plan runner features (plans, work rows, `next_actions`, `plan_load`, `chat_search`, digest, workers, PR loop) — separate trek `.scratch/plan-runner/`.
  - Hosting on the second laptop — wayfinder ticket [05](05-host-on-the-second-laptop.md).
  - Prompt-injection defenses beyond typed moves and caps (plan runner 8.2), notifications, and aiNho import of judge sessions.
- Decisions: [ledger.md](../ledger.md) D31–D48, INV-010..INV-015, PRG-003; this ticket's Resolution above.
- Issues:
  - [12-probe-pi-sdk-and-bridge.md](../issues/12-probe-pi-sdk-and-bridge.md)
  - [13-judge-store-in-kitchen-db.md](../issues/13-judge-store-in-kitchen-db.md)
  - [14-waiter-reply-entries.md](../issues/14-waiter-reply-entries.md)
  - [15-waiter-label-reason-and-rev.md](../issues/15-waiter-label-reason-and-rev.md)
  - [16-judge-router-answers-pings.md](../issues/16-judge-router-answers-pings.md)
  - [17-board-runs-the-judge-live.md](../issues/17-board-runs-the-judge-live.md)
  - [18-waiter-replies-look-right.md](../issues/18-waiter-replies-look-right.md)
  - [19-judge-failures-deadline-retry-archive.md](../issues/19-judge-failures-deadline-retry-archive.md)
  - [20-real-pi-judge-and-host-setup.md](../issues/20-real-pi-judge-and-host-setup.md)
  - [21-hitl-real-waiter-on-this-machine.md](../issues/21-hitl-real-waiter-on-this-machine.md) (`ready-for-human`)
- Verification feature: [.verification-skills/verify-tkitchen/features/waiter-board.md](../../../.verification-skills/verify-tkitchen/features/waiter-board.md) §8 (J1–J7)
- Coverage: [coverage-ledger-slice-3.md](../coverage-ledger-slice-3.md)

```gherkin
Feature: The waiter reads the card chat and replies under the ping

  Scenario: A ping gets a waiter reply under it, live and after reconnect
    Given a member is on card C1 and the host's judge is ready
    When the member posts "@waiter what did we decide?"
    Then the ping label moves through "thinking…" to "replied" without reloading
    And one Chat entry authored by "waiter" (with a "waiter" badge) appears under the ping
    And kitchen.db holds one "judge" Disposition for the ping with judgmentId, tokens and sessionFile
    And reconnecting the stream shows the same reply and "replied" label

  Scenario: Escalating tags the Host owner
    Given the judge chooses an escalate move for a ping
    When the judgment is posted
    Then the waiter reply under the ping starts with "@<owner login>" (or "Host owner:" if the owner never signed in)
    And the judge Disposition records outcome "escalated"

  Scenario: A second ping while the judge runs waits and is judged once
    Given the judge is currently answering ping A on card C1
    When ping B arrives on card C1
    Then ping B waits in "received" until ping A's session ends
    And a new judge session then answers ping B once, with one reply under each ping

  Scenario: A crash or busy board.db still posts each reply once
    Given the judge has committed a judgment in kitchen.db
    When the board crashes before posting the reply, or board.db returns SQLITE_BUSY
    Then restarting or retrying the outbox posts the reply once under its fixed id
    And the ping shows "replied" only after the reply entry exists in board.db

  Scenario: Failures, caps, timeout and no-judge show not answered with Retry
    Given the host has no ready judge, or the judge hits an error, timeout, hourly cap, or too-long chat
    When a member posts "@waiter help"
    Then the ping shows "not answered · <reason>" with a Retry button and no judge Disposition
    And clicking Retry after the condition clears returns 202 "received", re-checks readiness, and gets the ping answered

  Scenario: Stale GET cannot undo a newer waiter label
    Given the browser has received a waiter_status frame at rev 3 ("replied")
    When a delayed GET response arrives carrying the same ping at rev 2 ("thinking")
    Then the browser keeps "replied"

  Scenario: Archiving a card stops judging and suppresses unposted replies
    Given card C1 has a pending ping, a running judge session, or an unposted judgment
    When the Host owner archives card C1
    Then pending pings are skipped, a running session is aborted, and an unposted judgment is marked "suppressed" with no reply posted

  Scenario: Existing stores upgrade in place, notices stay git-only, and one board runs per home
    Given an existing v1 kitchen.db and slice-2 board.db
    When tkitchen board starts on them
    Then both upgrade in place keeping all prior rows
    And tkitchen notices history stays byte-identical with judge Dispositions present
    And starting a second tkitchen board on the same kitchen home exits 1 while tkitchen serve still runs
```

- Scenario coverage: live reply & reconnect → 14 AC1–AC5, 16 AC3, 17 AC1–AC2, 18 AC1–AC2, 20 AC1–AC7, 21 AC1; escalate → 16 AC4; batching → 16 AC5; crash/outbox → 14 AC2, 16 AC9–AC12, 17 AC3; failures/caps/timeout/Retry → 16 AC2/AC7–AC8, 17 AC4–AC5, 18 AC2–AC3, 19 AC1–AC9, 21 AC2; stale GET → 15 AC2–AC5; archive → 14 AC3, 19 AC4; upgrades/notices/lock → 13 AC1–AC8, 15 AC1.
- Indicate outcome: Pending — no delivery claim yet
