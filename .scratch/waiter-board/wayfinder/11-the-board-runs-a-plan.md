# The board runs a plan

Type: grilling
Status: resolved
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

## Slice outcomes

### Slice 7 — The board runs a plan

- Cut: 2026-12-29
- Base: `tkitchen @ 79fa3cd11f227d20187a76afeb981ca8a31b13a3`
- Delivery status: Planned — implementation and `/indicate` pending
- Intent: Let Host owners and invited editors run a card's full plan inside the Waiter Board browser UI — from `@waiter` grilling through answering questions, clicking **Verify Plan**, reviewing the revision diff and verifier findings, and clicking **Approve**, **Reject** (with comment), or **Hand over** — backed by `kitchen.db` as the single source of truth, inside a Big Split Modal with a pluggable right-pane slot, 3-role card permissions, a derived `"Needs you"` filter, and the Slice 5 D78 CLI seams.
- Expected end result: Clicking any card opens a Big Split Modal (`Chat` left | `Plan / Projections` right-pane plugin) without layout jump; answers in Chat or the Plan pane update `kitchen.db` live; owners manage `editor | viewer` roles via a Members dropdown; `[Verify Plan]` gates the fresh verifier until open questions settle; Reject requires a comment; `"Needs you"` filters cards purely from `nextActions` + pauses; and `plans-move.mjs` runs all 4 previously blocked CLI paths green.
- In this slice: 3-role card permissions (`owner | editor | viewer`) + `422 human_required` + `actor_snapshot`, explicit `request_verify` grilling gate + mandatory Reject comment, browser `/v1/cards/:id/plan*` routes + `plan_updated` / `card_members_updated` SSE (`planSeq`), Big Split Modal + `CardWorkspacePlugin` slot + `Plan / Projections` plugin + Members dropdown, derived `"Needs you"` toggle + badges, Slice 5 D78 CLI seams, and `sim/board-plan-ui.sim.ts` DST + `board-plan-ui.mjs` conformance.
- Not in this slice: Work DAG right-pane plugin ([06-card-shows-its-work-dag.md](06-card-shows-its-work-dag.md)), automated card-level Playwright verification station ([17-playwright-verification-station.md](17-playwright-verification-station.md)), Docker workers (`13`), GitHub/ADO PR poller (`14`), workflow blueprints (`16`), and cloud Dynamic Fabric deploy.
- Decisions: [ledger.md](../ledger.md) (`D105`–`D114`), [plan.md](../slices/s07-the-board-runs-a-plan/plan.md) (`Plan sha256: 3318c54f6e87ee9c77591e4168e8044bc1ddc03575b097c144aa11ad5167b9f4`), [verification-plan.md](../slices/s07-the-board-runs-a-plan/verification-plan.md) (`PLAN READY`), [coverage-ledger.md](../slices/s07-the-board-runs-a-plan/coverage-ledger.md).
- Tasks:
  - [36-card-roles-and-role-route.md](../slices/s07-the-board-runs-a-plan/tasks/36-card-roles-and-role-route.md)
  - [37-viewer-chat-and-answer-gates.md](../slices/s07-the-board-runs-a-plan/tasks/37-viewer-chat-and-answer-gates.md)
  - [38-core-human-required-and-actor-snapshot.md](../slices/s07-the-board-runs-a-plan/tasks/38-core-human-required-and-actor-snapshot.md)
  - [39-verify-gate-and-reject-domain.md](../slices/s07-the-board-runs-a-plan/tasks/39-verify-gate-and-reject-domain.md)
  - [40-verify-gate-sqlite-and-router.md](../slices/s07-the-board-runs-a-plan/tasks/40-verify-gate-sqlite-and-router.md)
  - [41-browser-plan-routes-and-dst-trace.md](../slices/s07-the-board-runs-a-plan/tasks/41-browser-plan-routes-and-dst-trace.md)
  - [42-plans-web-and-split-modal.md](../slices/s07-the-board-runs-a-plan/tasks/42-plans-web-and-split-modal.md)
  - [43-plan-workspace-plugin.md](../slices/s07-the-board-runs-a-plan/tasks/43-plan-workspace-plugin.md)
  - [44-needs-you-filter-and-badges.md](../slices/s07-the-board-runs-a-plan/tasks/44-needs-you-filter-and-badges.md)
  - [45-real-board-seams-and-full-gate.md](../slices/s07-the-board-runs-a-plan/tasks/45-real-board-seams-and-full-gate.md)
- Verification feature: [.verification-skills/verify-tkitchen/features/waiter-board.md](../../../.verification-skills/verify-tkitchen/features/waiter-board.md) (Section 11: `B1`–`B6`)

```gherkin
Feature: The board runs a plan

  Scenario: 3-role permissions and agent refusal
    Given a Board card where Alice joined by Invite link and Bob was switched to viewer in the Members dropdown
    When Bob posts "@waiter fix this" and tries to approve the Plan, and an agent RUN_TOKEN calls approve
    Then Bob's chat message saves with zero Waiter ping and his approve returns 403
    And the agent's approve fails at core with 422 human_required while Alice's editor approve succeeds with an actor snapshot

  Scenario: Live grilling to Verify Plan to Hand over in the Big Split Modal
    Given an owner opens a card with rev 1 and open question Q1 inside the Big Split Modal
    When the owner clicks an option for Q1 in the Plan pane and then clicks Verify Plan
    Then Chat and the Plan pane both update live from kitchen.db
    And a fresh verifier runs only after Verify Plan is clicked, submits rev 1 to pending_approval when clean, and lets the owner Approve and Hand over

  Scenario: Mandatory Reject comment and stale revision race
    Given a Plan in pending_approval at rev 2 open in the Big Split Modal
    When an editor tries to Reject with a blank comment, or submits Approve for rev 2 as rev 3 commits
    Then the blank Reject returns 400 with no state change and the stale Approve returns 409 stale and refreshes the modal to rev 3

  Scenario: Derived Needs-you filter and live SSE sync
    Given a board with cards needing Answer, Verify Plan, Approve, or Unpause across the three human-moved columns
    When the owner toggles the "Needs you" filter in the board header and resolves a card's action
    Then only cards with derived person actions or active pauses show under "Needs you"
    And resolving the action broadcasts plan_updated SSE and clears the badge immediately with no workflow_state column
```

- Scenario coverage:
  - `3-role permissions and agent refusal` → Tasks `36`, `37`, `38` (`R1`, `R2`, `R8`, `INV-035`)
  - `Live grilling to Verify Plan to Hand over in the Big Split Modal` → Tasks `39`, `40`, `41`, `42`, `43`, `45` (`R3`, `R4`, `R6`, `R7`, `R10`, `R12`, `INV-037`, `PRG-008`)
  - `Mandatory Reject comment and stale revision race` → Tasks `39`, `41`, `43` (`R5`, `R9`, `INV-036`)
  - `Derived Needs-you filter and live SSE sync` → Tasks `41`, `42`, `44` (`R6`, `R11`, `INV-038`)
- Indicate outcome: Pending — no delivery claim yet
