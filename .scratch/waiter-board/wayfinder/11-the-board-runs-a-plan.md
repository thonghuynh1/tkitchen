# The board runs a plan

Type: grilling
Status: open
Blocked by: 10 (user order D49; the screens show what the planning loop produces)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Plan runner phase 5, section 4.12 (`my-home/docs/plan-runner/current-stack-plan.md`); charted by D49 (user, 2026-12-04: phases 2, 3, 4, 5 in order on this map).

## Question

What does the board show and let people do for a plan: card detail with the current revision and its diff from the last, step notes, question blocks with option buttons, Approve and Hand over (Host owner only), and a "needs you" column built from `nextActions`? The Work DAG panel ([A card shows its Work DAG](06-card-shows-its-work-dag.md)) is the same phase and may join this slice or follow it.

## Slice when resolved

A whole plan is done from the board in a browser, from `@waiter` to Approve and hand-over, verified with Playwright through control-ui.
