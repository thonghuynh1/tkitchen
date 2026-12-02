# @waiter reaches the owner's machine

Type: grilling
Status: resolved
Blocked by:

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md).

## Question

How does one `@waiter` message become exactly one Trigger in the host's tkitchen (board and kitchen on the same machine since D1): how the board writes it (tkitchen as a library, or a producer reading the board's store; K-bot, K-trigger), its id recipe so a resent message is not a second Trigger, and what members see while the waiter is busy or not running (K-offline)? K-machine is settled by D1: the host takes it.

Plugs into the placeholder from [Board and card chat](01-board-and-card-chat.md) (the "mentions waiter" flag), not its internals. Owns a placeholder for [The waiter reads and replies](03-waiter-reads-and-replies.md): a reply channel back to the card, which today posts a fixed "received" message.

Borrow (D9, patterns only): cookout's webhook-command delivery (a `callId` per call, 5 persisted retries with backoff, pending deliveries resumed on restart; its `app/modules/webhook-commands/lib/server/delivery.ts`). Not its mention trigger, which is one POST with no retry or idempotency (`app/modules/triggers/lib/server/mentions.ts`). Dedupe still belongs on the kitchen side.

## Resolution (2026-12-02)

Resolved in [ledger.md](../ledger.md) (D19–D29; INV-005..INV-009, PRG-002; final model check PASS):
- **D19 Waiter mailbox (K-bot, K-trigger)**: a Chat entry that says `@waiter` and its mailbox letter are saved in one `board.db` transaction; a deliverer inside `tkitchen board` writes the Waiter ping to `kitchen.db` (INSERT OR IGNORE on a fixed id) and marks the letter delivered. Woken on save, on board start, and by one retry timer; no polling. `serve` need not run. `KitchenStore` gains WAL + `busy_timeout`.
- **D20 Order slip (K-id)**: the browser writes an Order slip per Send; a repeated POST with the same slip returns the saved entry. Waiter ping id = sha256("board-waiter", card, entry).
- **D21 Meta per Source (K-meta)**: Trigger meta chosen by `source` (git / board); `tkitchen notices` reads git only, output unchanged.
- **D22 Export**: `tkitchen export` skips board Triggers for now; `tkitchen.export/1` unchanged.
- **D23 Give-up (K-offline)**: 5 tries with backoff (~15 s), then "not delivered".
- **D24 Check, then Retry**: read `kitchen.db` before giving up; Retry (any card member) re-queues the same letter.
- **D25 Status label (K-reply-placeholder)**: `waiter.status` (sending / received / not delivered) + `waiter_status` live frame; placeholder for ticket 03, which adds the reply.
- **D26 Words (K-thread)**: `CONTEXT.md`: Producer → Source, `board:<card>`, Waiter ping, Waiter mailbox, Order slip.
- **D27 DST seams (K-seams)**: real SQLite per seed with crash and lock faults; every seed cleans up its temp folder.
- **D28 Slicing**: each issue carries its own DST faults as acceptance criteria.
- **D29 Upgrade**: an existing slice-1 `board.db` is upgraded in place.
- **D30 Mailbox owner (forced at cut)**: see ledger.

## Slice when resolved

A member writes `@waiter …`; the host's kitchen records one Trigger (`source: board`, `thread: board:<card>`, `actor: github:<id>`) and the card shows "received"; a resent message makes no second Trigger.

## Slice outcomes

### Slice 2 — Waiter ping reaches the kitchen

- Cut: 2026-12-02
- Base: `F:/MyWork/tkitchen` @ `de43ae20848ba9c283ee81b5b7238faff62c45c9` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `README.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md` from the trek session)
- Delivery status: Delivered and accepted 2026-12-02 at `38eac95` (issues 07–11 closed at `b3c9dab`)
- Intent: let any card member hand the host's kitchen a question with `@waiter`, and trust that it arrives exactly once — through crashes, a busy `kitchen.db`, and double clicks — while seeing where it stands.
- Expected end result: a `@waiter` message becomes exactly one Waiter ping in the host's `kitchen.db` (`source: board`, Thread `board:<card>`), the message shows `sending to waiter…` → `received` live for every member, or `not delivered` with Retry when the kitchen stays locked; `tkitchen notices` and `tkitchen export` behave exactly as before.
- In this slice: Trigger union and git-only notices/export (07); Waiter mailbox, deliverer, real-SQLite DST with cleanup (08); Order slip and the `board.db` upgrade (09); give-up with the kitchen check and Retry (10); status on the wire, `waiter_status` frames, the label and Retry button (11).
- Not in this slice: the waiter reading the thread and replying (ticket 03, the reply-only judge from the plan runner, which extends `waiter.status` with `replied`); board pings in the aiNho export (later ticket, K7); notifications; any `serve`-side Station for Waiter pings; the live home-PC GitHub + tunnel run (issue 06, still open).
- Decisions: [ledger.md](../ledger.md) D19–D30; this ticket's Resolution above.
- Issues:
  - [07-kitchen-reads-board-triggers.md](../issues/07-kitchen-reads-board-triggers.md)
  - [08-waiter-mailbox-delivers-one-ping.md](../issues/08-waiter-mailbox-delivers-one-ping.md)
  - [09-order-slip-one-entry-per-send.md](../issues/09-order-slip-one-entry-per-send.md)
  - [10-give-up-check-and-retry.md](../issues/10-give-up-check-and-retry.md)
  - [11-waiter-status-label-live.md](../issues/11-waiter-status-label-live.md)
- Verification feature: [.verification-skills/verify-tkitchen/features/waiter-board.md](../../../.verification-skills/verify-tkitchen/features/waiter-board.md) §7 (W1–W7)
- Coverage: [coverage-ledger-slice-2.md](../coverage-ledger-slice-2.md)

```gherkin
Feature: Waiter ping reaches the host's kitchen

  Scenario: A ping becomes one Waiter ping and shows received
    Given Alice is a member of card C1 on the host's board and tkitchen serve is not running
    When she posts "@waiter can you look at this?"
    Then kitchen.db holds exactly one Trigger with source board and Thread board:C1
    And Alice and the owner see "received" on her message without reloading

  Scenario: A lost reply and a second click make one message
    Given Alice posts "@waiter can you look at this?" and the reply is lost
    When she clicks Send again
    Then the card shows her message once and kitchen.db holds one Waiter ping

  Scenario: The board crashes right after saving the ping
    Given Alice's ping is saved but not yet in kitchen.db
    When the board process dies and is started again
    Then the ping reaches kitchen.db once and her message shows "received"

  Scenario: kitchen.db stays locked
    Given kitchen.db rejects writes for longer than 5 tries
    When the board gives up on Alice's ping
    Then her message shows "not delivered" with Retry, and kitchen.db holds no Waiter ping for it
    And when any member clicks Retry after kitchen.db frees, the message shows "received" and kitchen.db holds one Waiter ping

  Scenario: Git readers stay git-only
    Given kitchen.db holds git Triggers and a Waiter ping
    When the owner runs tkitchen notices history and tkitchen export
    Then both print exactly what they print without the Waiter ping

  Scenario: The slice-1 board keeps its chat
    Given the home PC has a board.db from slice 1 with chat in it
    When tkitchen board starts on it
    Then the old chat is still there and new pings work
```

- Scenario coverage: one ping → 08 AC2–AC3, 11 AC1–AC3; lost reply → 09 AC1, AC5, AC6; crash → 08 AC3–AC4; locked → 10 AC1–AC5, 11 AC2–AC3; git readers → 07 AC2–AC3; slice-1 board → 09 AC4.
- Indicate outcome (accepted by the user 2026-12-02, `38eac95`) — [journal](../journal.md#slice-2--waiter-ping-reaches-the-kitchen), [verification report](../verification-slice-2.md): D19–D30 confirmed in delivered behavior; S1 and S4 rest on harness proof (Jev inconclusive).
