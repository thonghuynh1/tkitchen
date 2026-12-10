# Workflow blueprints and the quick loop

Type: grilling
Status: open
Blocked by: 10 (the plan loop and its workflow settings object come first)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Raised by the user in the ticket 10 grill (D86, 2026-12-10): "two loops — the plan loop with all the gates, and an external loop like bug fix where the agent plans, verifies and ships without a human, then reports what it did and how it reproduced it", and "a blueprint yml file to make it easier rather than hard-code the flow".

## Question

How do workflows become YAML blueprints that pick and tune proven building blocks (roles and guides, gates, limits, models, report shape) without letting a file turn off a safety rule, and what does the quick loop (bug fix, small change) do end to end: who approves when no person does (D54 changes here), what "ship" means (commit on a branch, draft PR, merge; overlaps ticket 14), and the report with what changed, the repro and the proof?

- Starting shape: ticket 10's typed workflow settings object (D86).
- Hard rules a blueprint cannot change: verify on, verifier and reviewer fresh, no self-verify, at most one open work row, nothing approved that nobody saw (INV-016..028).
- Proof: each switch modeled both ways once, so any blueprint made of them is covered.

## Slice when resolved

`@waiter the save button crashes on empty title` on a card runs the bugfix blueprint: planner, fresh verifier, implementer, ship, and a report on the card with the repro and proof, with no person in between; a feature request on the same board still runs the plan loop with the owner's Approve.
