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

**Plan**:
The written plan of work for one Board card. A card has at most one open Plan (status `draft`, `pending_approval` or `approved`); a `skipped` or `closed` Plan stays readable. During `draft` grilling, an `owner` or `editor` clicks Verify Plan (`request_verify`) once all Plan questions are settled to launch the fresh verifier; blocker-fix revisions carry the verify request forward until clean or a human question. An `owner` or `editor` approves and hands over the Plan.
_Avoid_: task list

**Plan revision**:
One whole saved copy of a Plan, numbered from 1 and named by a hash of its content. Saving from an out-of-date base revision changes nothing, and saving the same content again saves nothing new.
_Avoid_: plan version

**Plan step**:
One unit of work inside a Plan revision: a key (lowercase words joined by hyphens), a title, an optional repo, the keys it depends on, and its substeps.
_Avoid_: work item

**Step run**:
The progress of one Plan step (`pending`, `in_progress`, `ready_for_review`, `in_review`, `changes_requested`, `awaiting_merge`, `done` or `failed`), kept when a later Plan revision keeps the step's key. Every write checks the version the writer read and raises it.
_Avoid_: step progress

**Plan question**:
A question the Judge asks about a Plan, answered by an `owner` or `editor` (or by the Judge for an `editor`); an assumption counts as the answer until an `owner` or `editor` replaces it. A save counts an answer as used only when the save names the answer it read, or the answer was recorded before the save's base revision.
_Avoid_: plan prompt

**Plan validation**:
One verdict, `ready` or `not_ready`, that a session other than the writer gives a Plan revision, with its Plan findings; it is `not_ready` exactly when a blocker is open. A session gives one per revision, and three `not_ready` in a row ask an `owner` or `editor` to decide.
_Avoid_: plan review

**Plan finding**:
One point a verifier raises on a Plan revision, either a `blocker` or a `warning`. A later save marks it addressed in a revision or ignored with a reason. A Plan revision with an open blocker is never submitted, approved or handed over, and nobody can force it; warnings never block.
_Avoid_: plan concern, review note

**Plan decision**:
The record of one act on a Plan by an `owner`, `editor`, or the router: `request_verify`, `approve`, `reject` (with mandatory comment), `force_submit`, `hand_over`, `skip`, `close`, or `decide_escalation`, with the revision it applies to and an immutable `{ id, name, kind }` actor snapshot. Agents and router are refused with `human_required` on human-only moves.
_Avoid_: owner ruling

**Card role**:
One Board user's permission on a Board card: `owner` (the Host owner — full control plus archiving, removing members, Close sharing, and changing roles), `editor` (default on Invite link — chats, triggers `@waiter`, answers Plan questions, requests verification, approves, rejects with a comment, hands over, unpauses), or `viewer` (reads and chats only — cannot trigger `@waiter` or mutate the Plan).
_Avoid_: access level

**Workspace plugin**:
One swappable right-pane panel rendered beside Card chat inside a Board card's split modal (Slice 7 ships the Plan / Projections plugin; Work DAG and Playwright verification register into the same slot later).
_Avoid_: side widget

**Next action**:
One item on a Plan's to-do list, naming what to do and who takes it (a person, the router or the Judge); the router acts only on listed ones.
_Avoid_: to-do item

**Plan move**:
One request a Judge or the router makes of a Plan (plan, revise, verify, submit, implement, review, rework and the like). A list of moves is checked in order and passes whole or not at all.
_Avoid_: judge instruction

**Work request**:
One queued job for a Plan (`planner`, `verifier`, `implementer`, or `reviewer`) stored in `plan_work`, unique per open `(plan, role, step, rev)`.
_Avoid_: job ticket

**Work run**:
One execution attempt of a Work request stored in `plan_run`, carrying a hashed run token, process or container handle, and outcome (`clean`, `concern`, or `failed`).
_Avoid_: execution record

**Dispatcher**:
The Station that runs periodic and woken rounds (`follow`, `release`, `finish`, `start`) over Work requests, enforces the concurrency cap, and writes a `"run finished"` Trigger when a Work run ends.
_Avoid_: scheduler daemon

**Role guide**:
The instructions one role follows (`judge`, `planner`, `verifier`, `implementer`, `reviewer`), built into the CLI and printed by `tkitchen guide <role>`. Every worker guide carries the same four hard stops.
_Avoid_: agent prompt, persona

**Stored session**:
The raw session a Work run uploads when it finishes, kept in `kitchen.db` with its program, model and context size. A planner Revise continues it only for the same program and under 200k tokens; otherwise the planner starts fresh.
_Avoid_: session snapshot

**Chat summary**:
A Judge-written summary of a Board card's chat up to one message, saved in the same decision that answers a ping when messages were skipped or the chat after the last summary passes 60k tokens. Later Judges read the summary and the newest messages, and read or search older ones within the Judge grant's chat budget.
_Avoid_: chat recap

**Judge grant**:
What a Judge session may touch: one Board card and its Plan, until the session ends or its deadline passes, and at most 60k tokens of that card's chat. Every Judge tool call is checked against it; no tool names a card.
_Avoid_: judge scope

**Work pause**:
A stop on new Work runs, for one Board card after three failed runs in a row, or for the whole host after a setup failure (login, quota, unknown model, missing program). An `owner` or `editor` lifts it by clicking Unpause or asking the waiter to retry.
_Avoid_: circuit breaker, cooldown

**Plan router**:
The Station that reacts to `"run finished"` Triggers and Plan writes, advancing mechanical Next actions on its own and handing failures, concerns, findings, or new open questions to the Judge.
_Avoid_: plan controller

## Flagged ambiguities

- The vault plan called the kitchen "the yard" until 2026-11-22: resolved, it is **tkitchen**, "the kitchen" in plain words.
- "event" names both the concept and the table: resolved, the concept is **Trigger**, the table stays `event`.
- "dish" (ledger A6) meant a station's job: resolved, use **Station**.
