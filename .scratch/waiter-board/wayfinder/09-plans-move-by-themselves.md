# Plans move by themselves

Type: grilling
Status: open
Blocked by: 08 (user order D49; the router and dispatcher read the plan store's rows)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Plan runner phase 3, sections 4.5, 4.6 and 4.8 (`my-home/docs/plan-runner/current-stack-plan.md`); charted by D49 (user, 2026-12-04: phases 2, 3, 4, 5 in order on this map).

## Question

How do plans move without a person: the `tk plan` / `tk work` / `tk question` / `tk step` verbs with run tokens, the router's mechanical transitions (verify after save, submit after Ready, review after ready-for-review, close when all steps settle), the judge's moves that request work, the work table and its executor, and the dispatcher round (follow, release, finish, start)?

- **Workers without containers.** The container spike (phase 0) is deferred and this machine has no Docker. What runs a work row meanwhile: a local headless Pi in a fresh worktree, a fake worker that only writes "done", or nothing until Docker. `startWorker(work)` stays the one seam (4.1 rule 3).
- **The "worker finished" Trigger** and how it re-enters the router built in slice 3.

## Slice when resolved

`@waiter` on a card with a plan leads to exactly one work row, a worker runs it, and its "worker finished" result reaches the card, with a host crash in between still giving one row.
