# Agents plan a card

Type: grilling
Status: open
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
