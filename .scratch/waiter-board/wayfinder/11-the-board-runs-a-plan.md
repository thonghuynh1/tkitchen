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

## Comments

- Feedback from slice 5 indicate (D78, 2026-12-09): "accept D-1". P1–P4 of slice 5 were proven at integration tier only. Driving `@waiter` → plan → worker → judge through the real `tkitchen board` needs three seams this ticket should provide or plan for: a scripted judge for `tkitchen board` (`modules/cli/lib/adapters/board-judge.ts:42`), a headless worker-launcher override on the CLI (`modules/cli/lib/adapters/board-plans.ts:86-94`), and owner plan lifecycle actions (Approve, Hand over; `modules/cli/lib/adapters/run.ts:341-356`). Then extend `.verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` so it clears its four CLI BLOCKED checks.
- Mimer architecture transfer (2026-12-09):
  - **Layer 3 `422 HumanRequired` + `Actor` snapshot:** Enforce `HumanRequired` (`422`) inside the core domain for Approve / Hand over (not only at the HTTP route layer), so a `RUN_TOKEN` worker (`Kind = Agent`) can never self-approve even if a route guard is miswired; persist immutable `Actor(Id, Name, Kind)` audit snapshots on approvals and decisions.
  - **Pure derived `nextActions`:** Keep the "needs you" view strictly derived from `nextActions(facts)` with zero parallel mutable `workflow_state` columns.
  - **Playwright verification station:** Decide whether card-level Playwright verification (fresh session + clean checkout + screenshot/trace evidence posted back to the card) lands in this slice or splits into a follow-up station ticket.
