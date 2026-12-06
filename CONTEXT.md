# tkitchen

The kitchen takes orders from many sources, routes each to the stations that handle it, and records what each station did. One kitchen runs per machine; v1 watches git only.

## Language

### Orders and records

**Trigger**:
One immutable record of something that happened, written once by a Source and identified by its source identity plus version.
_Avoid_: event (in prose; `event` is the table name), message, order as a name for a Trigger

**Thread**:
A named conversation a Trigger belongs to: `git:<repo>:<branch>`, `<forge>:<repo>:<pr>`, or `board:<card>` (one Board card's chat).
_Avoid_: topic, channel

**Disposition**:
One station's recorded decision about one Trigger on one Thread, kept only on the machine that made it.
_Avoid_: result, handling, ack

**Source**:
A place that writes Triggers, named by the Trigger's `source` field: `git` (writes during a Round) and `board` (writes a Waiter ping).
_Avoid_: producer, source plugin, feed

**Station**:
A consumer that reads Triggers and writes Dispositions (v1: the notice station).
_Avoid_: dish, handler, worker (a worker is a tstack or Pi agent)

**Round**:
One git Source pass over one repo: read the remote, read open PRs, record what moved.
_Avoid_: poll, tick, sync

### Branches

**Watched branch**:
A branch pushed to the remote and not merged into its base or into another pushed branch.
_Avoid_: tracked branch, active branch

**Base**:
The branch a watched branch was cut from and merges back into, found from evidence and never guessed.
_Avoid_: parent, upstream, target (target is a PR's field)

**Base evidence**:
The rung that settled a Base: explicit override, open PR target, creation reflog, or creation reflog tip.
_Avoid_: heuristic, guess

**Base moved**:
The Trigger written when a Base that has children gets a new head.
_Avoid_: base changed, upstream update

**Notice**:
A current, open statement that a watched branch is behind its Base, has no Base (`needs_base`), or has conflicting evidence (`ambiguous`).
_Avoid_: alert, notification, warning

## Relationships

- The git **Source** writes **Triggers** during a **Round**; the board **Source** writes a **Waiter ping** through the **Waiter mailbox** when a **Chat entry** says `@waiter`.
- A **Trigger** belongs to one or more **Threads**; a **Base moved** Trigger has one Thread per child branch.
- A **Station** writes at most one **Disposition** per **Trigger** and **Thread**.
- Each **Watched branch** has exactly one **Base**, or a **Notice** of `needs_base` or `ambiguous`.
- A **Notice** closes by itself when its branch catches up or stops being a **Watched branch**.

## Example dialogue

> **Dev:** "C got a push. Does every branch on the repo get a **Trigger**?"
> **Domain expert:** "No. One **Base moved** **Trigger**, with a **Thread** for B and one for D, because only they have C as their **Base**."
> **Dev:** "And if B merges C later, do we need another **Trigger** to close B's **Notice**?"
> **Domain expert:** "No. The next **Round** sees B caught up and the **Notice** closes. **Triggers** are history; **Notices** are what is open now."

### Waiter board

**Board user**:
A person signed in to the waiter board with GitHub, identified by `github:<numeric id>` and never by their login.

**Host owner**:
The one Board user pinned by `TKITCHEN_BOARD_OWNER_GITHUB_ID`; the only person who runs the board's owner actions.

**Board card**:
One item on the waiter board, in exactly one column (`todo`, `doing`, `done`), with the Host owner and its invited members; each card has its own chat.
_Avoid_: kanban item

**Invite link**:
The one active, multi-use link `<public url>/invite/<token>` that lets any signed-in Board user join a Board card; removing a member, Close sharing, or archiving revokes it for good.
_Avoid_: invitation code, share token

**Close sharing**:
The Host owner's action that revokes a Board card's Invite link and removes every member but the Host owner, closing their live streams at once.
_Avoid_: unshare

**Archived card**:
A Board card the Host owner soft-deleted: its row and chat stay in `board.db` with `archived_at` set, and nobody can reach it.
_Avoid_: hard delete, purge

**Chat entry**:
One line of a Board card's chat, numbered by a per-card `seq`; a reply points at a top-level Chat entry, never at another reply.
_Avoid_: chat line (the wire and the UI still say "message")

**Order slip**:
The id the browser writes when a Board user places an order (sends a Chat entry), so sending the same slip again saves one Chat entry.
_Avoid_: send key, idempotency key

**Waiter ping**:
The Trigger the board writes when a Chat entry says `@waiter`: source `board`, Thread `board:<card>`, actor `github:<id>`, human, addressed `direct`, its text untrusted.
_Avoid_: mention trigger, bot event

**Waiter mailbox**:
The board's saved list of Waiter pings not yet in the kitchen; each one ends received or not delivered.
_Avoid_: outbox

**Waiter reply**:
A Chat entry the waiter writes under a Waiter ping, with author `waiter` instead of a Board user; it never makes a Waiter ping of its own.
_Avoid_: bot message, bot reply

**Judge**:
The one waiter session that answers a Board card's Waiter pings: it reads the card's chat, decides a reply or an escalation for each ping, and records that decision as a Disposition. A Judge is the board's waiter at work on one card, not a Station; a Station is a kitchen consumer, and the Judge's Disposition is the record it leaves, with the Waiter reply as what Board users see.
_Avoid_: bot session, waiter agent

## Flagged ambiguities

- The vault plan called the kitchen "the yard" until 2026-11-22: resolved, it is **tkitchen**, "the kitchen" in plain words.
- "event" names both the concept and the table: resolved, the concept is **Trigger**, the table stays `event`.
- "dish" (ledger A6) meant a station's job: resolved, use **Station**.
