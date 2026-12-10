# Agents plan a card on the waiter board, from @waiter to a submitted plan
Status: confirmed
For: grill-with-docs
Owner: user

## Description
Problem: `@waiter` can only reply in chat. Plans can be stored and moved, but no agent knows how to write, question or check one, so every plan still needs a person to drive it.
Who and when: the Host owner (or a card member) asks `@waiter` to plan something on a card. Today → a chat reply. After → agents ask what they need in the chat, revise the plan from the answers, have it checked by a separate agent, and submit it for the owner's approval with nobody steering.

## Acceptance criteria
- AC1: Given a card with no plan, when the owner asks `@waiter` to plan a change, the waiter opens a plan and a planner agent starts on it; a plain question still gets only a chat reply.
- AC2: When the planner needs a decision, a question with options appears on the card; an answer in chat is recorded and leads to a new plan revision.
- AC3: Every revision is checked by a verifier that did not write it and never sees the waiter's instructions. Each finding is blocking or a warning: a blocking finding keeps the plan from reaching implementation; warnings alone still let it go on to implementation.
- AC4: A plan that passes the check is submitted for the owner's approval with no person stepping in between `@waiter` and Submit.
- AC5: A long chat still gets an answer: the waiter works from a summary plus recent messages and can look up older ones.
- AC6: An agent stops and says why instead of doing something irreversible, security-sensitive or outside the card's repo; a worker that keeps failing is paused, not retried forever.

## Out of scope
- Board screens for plans, Approve and Hand over buttons, Work DAG panel (ticket 11 / 06).
- Implementing and reviewing steps after approval beyond what the guides need ?.
- Docker workers, GitHub/ADO loop, PRs (tickets 13, 14).

## Constraints
- One Windows host, no Docker; workers are visible Pi terminals (D72).
- Real model runs use the owner's model accounts; keep them to a handful per check ?.
- Safety wins over speed: a wrong plan move or runaway worker is worse than a slower plan.

## Agent decides
- Guide wording and file layout, tool lists per role within the read-only/editing split, internal names and JSON shapes.
