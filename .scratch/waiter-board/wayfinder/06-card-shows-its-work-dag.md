# A card shows its Work DAG

Type: grilling
Status: open
Blocked by: 09 (user deferred it, 2026-12-04; work rows exist only after 09)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Graduated from the map's **Parked ideas** (user, 2026-12-04): [work-dag-plan.md](../work-dag-plan.md).

## Question

What does a card show while work runs on it, and what store feeds it, so the panel can be built before anything real writes to it?

- **Source (K-dag-source).** Its own `modules/work-dag/` store (`WorkRun`, `WorkTask` in `board.db`, as the plan proposes), or a read model over the plan runner's work rows and judgments (plan runner 4.12, phase 5), which do not exist yet?
- **Runs (K-dag-runs).** One run per card, replaced on the next `@waiter`, or a history of runs with the latest shown (plan runner open decision 5)?
- **Task states (K-dag-states).** `waiting / ready / active / verifying / done / blocked`; who moves `waiting → ready` (the store on write, or the producer); the cycle guard on `dependsOn`.
- **Who sees it (K-dag-access).** Every card member, read-only; removal, Close sharing and archive cut it like chat (D14, D17).
- **Live (K-dag-live).** One `work_dag_updated` frame on the per-user stream (D16): whole snapshot or changes, and how a reconnect catches up.
- **UI (K-dag-ui).** Variant B (`Chat | Work DAG | Live Queue`) only when the card has a run, otherwise today's chat panel; the progress pill on `CardItem`; whether clicking a task opens its diff (likely parked).

Owns a placeholder for [Who writes a card's Work DAG](07-who-writes-the-work-dag.md): the write side (publish a run, update a task) that the producer will call, with no caller in this slice, so no card shows a panel until ticket 07 is built.

Prototype already done: branch `prototype/work-dag` (`59b5664`) and `src/prototype/` on main; the user picked Variant B.

Touches code that slice 3 (issues 12–21) is still changing: `src/components/card-chat-panel.tsx`, `modules/live/web.ts`, `modules/board-http/`. Grill against slice 3's planned shape; cut only after the cutting gate passes.

## Slice when resolved

A member who opens a card with a run sees `Chat | Work DAG | Live Queue`, updated live as tasks change, and the card shows its progress pill on the board; a card with no run looks exactly as today.

## Comments

- 2026-12-04 (user): deferred, "maybe this can be later". Unclaimed after the background digest; no decision taken. The plan store and work rows come first, so this ticket's K-dag-source can be grilled against real work rows.
- 2026-12-29 (D106, D113): stays its own follow-up slice; mounts cleanly as a second right-pane `Workspace plugin` inside Slice 7's Big Split Card Modal reading `modules/plans` step/work rows.
