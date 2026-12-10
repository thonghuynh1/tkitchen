# Agents plan a card

Type: grilling
Status: resolved
Blocked by: 09 (user order D49; the planning loop needs work rows and the dispatcher)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Plan runner phase 4, sections 4.4, 4.8 and 4.9 (`my-home/docs/plan-runner/current-stack-plan.md`); charted by D49 (user, 2026-12-04: phases 2, 3, 4, 5 in order on this map).

## Question

How does a card go from `@waiter` to an approved plan with no hand-holding: the five role guides and tools per role, the judge's plan moves (`question`, `answer`, `revise`, `replan`, `instruct`; this ends the reply-only rule of D4), resume against fresh for a planner Revise, and the digest plus `chat_search` for long chats?

## Slice when resolved

A real card goes from `@waiter` to a question, an answer in chat, revision 2, a fresh verify and Submit, with the verifier in a different session from the planner.

## Grilling inputs (added 2026-12-09 from Mimer architecture transfer)

- **Anti-thrash review rules:** Adopt a 3-tier concern taxonomy (`blocking` / `warning` / `note`) plus a **previously-passed `warning` ceiling** in the `verifier` and `reviewer` guides so Planner ↔ Verifier cannot ping-pong infinitely on style nits.
- **Control-Plane Gravity & 3-layer packaging:** Keep the 5 station workflow guides embedded and version-locked inside the `tkitchen` CLI (so CLI flags and guides never drift), keep repo `{conventions}` skills external (synced atomically via staging + move), and explicitly forbid agents from calling `gh pr create` or `az boards` directly.
- **4 explicit agent hard stops:** Encode clear hard-stop rules (irreversible/destructive ops, unstated security-sensitive actions, side effects outside the branch/repo, or broken plan design) so agents don't stall on minor mismatches.
- **Context bloat on Revise:** Re-evaluate `resume` vs. fresh session on planner Revise — cap resume depth or default to a fresh session fed the revision diff + blocking findings to avoid 150k+ context bloat.
- **Slice 5 hardening carry-over (or split if large):** Confirm whether per-card/host failure cooldown (`BackOffAfterFailure`, e.g. 15m) and a hard worker deadline belong in the dispatcher alongside these guides so a broken model/token cannot burn-loop failing terminals.

## Resolution (2026-12-10)

TICKET_RESOLVED — Agents plan a card (user confirmed the final walkthrough, 2026-12-10). Decisions D80–D90 in [ledger.md](../ledger.md#ticket-10-agents-plan-a-card-started-2026-12-10); brief [brief.md](../brief.md); invariants INV-029..INV-033, PRG-006, PRG-007 (`model/agents-plan.mjs`, `model/agents-guard.mjs`, 10/10 mutants killed). Ends D4 (D88). Quick loop and YAML blueprints → [16](16-workflow-blueprints-and-quick-loop.md); Docker runner stays with [13](13-docker-worker-and-token-broker.md) (signals only, D89).

## Slice outcomes

### Slice 6 — Agents plan a card

- Cut: 2026-12-10
- Base: `C:/Hackathon/tkitchen` @ `b0d54f44bca505362ba6b59aff38344d551c7a90` (`feature/waiter-board`; planning edits uncommitted)
- Delivery status: Planned — implementation and /indicate pending
- Intent: the Host owner gets a plan written, questioned, revised and checked by agents with nobody steering between `@waiter` and Submit, without runaway cost or a blocked plan slipping through.
- Expected end result: `@waiter plan …` opens a plan; a planner asks in chat, revises from the answer (continuing its stored session when allowed); a fresh verifier records blocker/warning findings; blockers stop Submit, Approve and Hand over; three blocked checks hand the plan to the owner; the judge reads at most 60k tokens of chat; failing workers are paused.
- In this slice: tasks 29–35 below.
- Not in this slice: quick loop and YAML blueprints (ticket 16); board screens and buttons (ticket 11); Docker runner (ticket 13); implementer/reviewer on a real model; per-role models.
- Decisions: [ledger D80–D104](../ledger.md#ticket-10-agents-plan-a-card-started-2026-12-10); plan [10-agents-plan-a-card.md](../plans/10-agents-plan-a-card.md)
- Tasks: [29](../issues/29-waiter-opens-a-plan-and-role-guides.md), [30](../issues/30-verifier-findings-and-hard-block.md), [31](../issues/31-stored-session-resume.md), [32](../issues/32-judge-chat-budget-and-gate.md), [33](../issues/33-work-pauses-and-run-limits.md), [34](../issues/34-agents-dst-and-model-conformance.md), [35 HITL](../issues/35-hitl-real-card-plans-itself.md)
- Verification feature: `.verification-skills/verify-tkitchen/features/waiter-board.md` → Drive scenario 10 (A1–A7)

```gherkin
Feature: Agents plan a card

  Scenario: The owner gets a plan with no hand-holding
    Given a card with no plan and the owner's models configured
    When the owner writes "@waiter plan dark mode" and answers the planner's question in chat
    Then a plan opens, revision 2 uses the answer, a fresh verifier finds no blocker, and the plan is submitted

  Scenario: A member asks for a change
    Given a card shared with member Bob
    When Bob writes "@waiter can we add dark mode?"
    Then the waiter asks the owner in chat and no plan or worker starts

  Scenario: A blocker never reaches implementation
    Given revision 2 has an open blocker
    When anyone tries submit, force submit, approve or hand over
    Then each is refused, and after three blocked checks in a row the card shows "blocker needs you"

  Scenario: A long chat stays cheap
    Given a card with 400k tokens of chat
    When someone pings the waiter
    Then the judge reads at most 60k tokens, searches older messages within that budget, and only on this card

  Scenario: A broken login stops at one run
    Given the worker model's login has expired
    When a planner run fails with a login error
    Then all workers pause after that one run until the owner writes "@waiter retry"
```

- Scenario coverage: owner plan → 29 (+35 real run); member request → 29; blocker → 30; long chat → 32; broken login → 33; all scenarios under faults → 34.
- Indicate outcome: Pending — no delivery claim yet
