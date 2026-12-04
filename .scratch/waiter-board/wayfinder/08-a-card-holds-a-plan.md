# A card holds a plan

Type: grilling
Status: resolved
Blocked by: 

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Plan runner phase 2, sections 4.2 and 4.3 (`my-home/docs/plan-runner/current-stack-plan.md`); charted by D49 (user, 2026-12-04: phases 2, 3, 4, 5 in order on this map).

## Question

What is a card's plan, and which rule decides what may happen to it next, so the router, the judge, the CLI and the board all read one answer?

- **Card and plan.** One plan per card (`card_id` unique in 4.2) or several, given that `replan` "closes this plan and opens a new one on the same card" (4.4). Who starts a plan: `@waiter plan this` through the judge, a button for the Host owner, or every card has one.
- **Store.** `modules/plans` with a pure core and its own SQLite adapter in `kitchen.db`, and how it meets slice 3's judge tables (`judge_hold`, `judge_session`, `ping_answer`, D33), which the plan runner's `plan.judge_hold` and `judgment` were meant to replace "without moving data between files".
- **Plan states.** Mimer's Draft, PendingApproval, Approved, Skipped, Closed, with one approver (the Host owner, D13); which guards we keep (submit needs no open question; NotReady blocks unless forced).
- **Revisions and steps.** Whole-snapshot revisions with a SHA-256 hash and a base-revision check; step keys stable across revisions, no cycles; step progress keyed by step key with Mimer's step states.
- **The brain.** `nextActions(plan)` as a pure function with the "taken by" column (person, router, judge), and how `decide` checks a move against it.
- **What a person sees in this slice.** The plan runner checks phase 2 with tests only; the CLI is phase 3 and the board UI phase 5.

Owns placeholders for [Plans move by themselves](09-plans-move-by-themselves.md) (the work table and its open-row unique index, written by nobody yet) and [The board runs a plan](11-the-board-runs-a-plan.md) (a read model of plan, steps, questions and actions).

Touches `kitchen.db` and `modules/judge`, which slice 3 (issues 12–21) is still building: grill against slice 3's planned shape; cut only after the cutting gate passes.

## Slice when resolved

A card can hold a plan: revisions save and conflict as Mimer's do, step progress survives a new revision, and `nextActions` names every legal move and who takes it, proven by table-driven tests for every state, arrow and move.
