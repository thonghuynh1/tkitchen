---
repo: C:/Hackathon/tkitchen
step: agents-dst-and-real-run
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D80, D100, D103]
status: open
blocked_by: [34-agents-dst-and-model-conformance]
labels: [ready-for-human]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `agents-dst-and-real-run` (HITL part)
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`
- Closes HITL issue `21-hitl-real-waiter-on-this-machine.md`.

## What to build

Done by: Host owner. One real card goes from `@waiter` to Submit on the owner's own models, twice: once with a continued Revise, once with a forced fresh Revise. Numbers are recorded; nothing switches automatically (D103).

Covers `10-agents-plan-a-card/R14`.

## Implementation map

- **D80**: real run on this machine with `TKITCHEN_JUDGE_MODEL` and `TKITCHEN_WORKER_MODEL` set by the owner.
- **D100**: fresh control on the same card: restart the board with `TKITCHEN_RESUME_CAP_TOKENS=1` and use `@waiter replan` for the second change (the first plan is still pending approval); the measured fresh Revise is the one after the owner's answer, not the replan.
- **D103**: record tokens and time per judge event, and per Revise tokens, time and whether the revision used the answer, in `.scratch/waiter-board/verification-slice-6.md`; the owner decides later whether to switch the default.

## Acceptance criteria

- [ ] Continued Revise to Submit
  - Do: with a fresh `TKITCHEN_HOME`, run `tkitchen board`; on a new card write `@waiter plan <a small change>`; answer the planner's question in chat; wait for Submit
  - Expected: plan `pending_approval`; the verifier's session id differs from the planner's; the verifier's prompt contains no brief; the Revise ran with `pi --session` (continued)
  - Fails when: "Continued Revise to Submit" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Forced fresh Revise to Submit
  - Do: restart with `TKITCHEN_RESUME_CAP_TOKENS=1`; on the same card write `@waiter replan <a second small change>`; answer the new question; wait for Submit
  - Expected: second plan `pending_approval`; the Revise after the answer ran without `--session`
  - Fails when: "Forced fresh Revise to Submit" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Recorded
  - Expected: `verification-slice-6.md` lists per judge event tokens and seconds, and per Revise tokens, seconds and "answer used: yes/no"; every guide deviation seen (wrong move, unanswered finding, no search before an old-decision answer) is listed; issue 21 set to `status: closed` with a link
  - Fails when: "Recorded" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## Blocked by

- Local: `34-agents-dst-and-model-conformance.md` (all AFK work and `pnpm run check` green first)

## Findings

- **Smoke run gap (`tkitchen` not on worker `PATH`)**: Workers launched by `LocalTerminalPiLauncher` were prompted with `Run \`tkitchen guide\` and do what it says`, but `tkitchen` was not on the child `PATH` on hosts without a global `npm link` of `package.json`'s `bin` entry, so the real planner could not run `tkitchen guide`. Fixed in `modules/dispatcher/lib/adapters/` (`tkitchen-shim.ts`, `local-terminal-pi.ts`) by generating `tkitchen.cmd` and `tkitchen` shims under `<sessionRoot>/_bin` pointing Node at `modules/cli/lib/adapters/main.ts` and prepending that directory to the launched worker's `PATH`.
