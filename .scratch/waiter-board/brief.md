# Plans move by themselves on the waiter board
Status: confirmed
For: grill-with-docs
Owner: user

## Description
Problem: A card can hold a plan and `@waiter` can reply in chat, but nothing turns a ping or a plan state change into worker runs or moves a plan forward on its own.
Who and when: The host owner (or a card member) pings `@waiter` on a card with a plan, or a worker finishes a step. Today -> only a chat reply happens and plans sit still. After -> work is queued once, a worker runs it without Docker, mechanical transitions advance automatically, and the outcome lands back on the card.

## Acceptance criteria
- AC1: Given a card with a plan, when someone pings `@waiter` to request work, at most one work item is queued and started, even across duplicate pings or a host crash in between.
- AC2: When a worker finishes cleanly, the card gets a short update and any single legal mechanical next step (verify after save, submit after Ready, review after ready-for-review, implement after hand-over, close when all steps settle) runs automatically with no judge call.
- AC3: When a worker fails, reports a concern, or leaves verify/review findings, the card's judge wakes to decide the next move and reply on the card.
- AC4: A worker reads the plan, updates progress/questions/verdicts, and finishes (including with a concern) via CLI commands gated by a per-run token; if a worker dies mid-run, its hold is released and a failure reaches the card.
- AC5: Workers run locally without Docker for now by starting a normal terminal Pi so the run can be watched and proved directly (`?` terminal host and exit tracking), behind one swappable seam so containers can be wired in later.

## Out of scope
- Docker containers and container image build (deferred; rewired later).
- Full agent guides, long-chat digests, and end-to-end planning prompts (Ticket 10).
- Board UI for plans, approval buttons, and Work DAG panel (Ticket 11 / 06).
- GitHub PR watcher and PR comment loop (Phase 6).

## Constraints
- No Docker on this machine; skip Docker for now and keep worker startup rewirable later.
- Single local host; crash safety (no duplicate runs, no lost worker results, holds always released) wins over speed.

## Agent decides
- Internal table/column names, CLI JSON field layout, and internal helper structure within existing repo rules (`?`).
