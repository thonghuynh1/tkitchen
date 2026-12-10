# Coverage ledger — Slice 6 (Agents plan a card)

- Slice: 6
- Cut: 2026-12-10
- Base: `C:/Hackathon/tkitchen` @ `b0d54f44bca505362ba6b59aff38344d551c7a90` on `feature/waiter-board` (ticket 10 planning, model, `CONTEXT.md` and verification-feature edits uncommitted in the working tree)
- Source plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` (PLAN READY)
- Source brief: `.scratch/waiter-board/brief.md`
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md`
- Cutting gate: `ALLOW` (ledger "Cutting gate (Slice 6 — Ticket 10)"; rechecked at publication: open issues 06 and 21 are manual HITL with no code edits; 21 is closed by issue 35)

| Spec / Decision / Invariant | State |
|---|---|
| R1, R2, R3, R8, R12, R13 / D81, D86, D88, D93, D94, D97, D102, D104 (open, bind, sort, guides, worker model, question → answer → rev 2, replan) | covered by task 29 |
| R6, R7, R15, R17, R21 / D83, D84, D90, D92, D96, D98 / INV-029, INV-031, PRG-006 | covered by task 30 |
| R4, R5, R16 / D82, D95, D100, D101 / INV-030 | covered by task 31 |
| R9, R10, R19, R20 / D85, D87, D99 / INV-033, INV-034 | covered by task 32 |
| R11, R18, R22 / D89, D91 / INV-032, PRG-007 | covered by task 33 |
| DST sweep + trace conformance for INV-029..034, PRG-006, PRG-007 | covered by task 34 |
| R14 / D80, D103 (real run, measurements) | HITL — task 35 |
| Edges: ticket 11/16/13 consumers | deferred/out of scope — read by later tickets; `PLAN_LOOP` (task 29) is ticket 16's placeholder; `RunLauncher` report (task 33) is ticket 13's contract |
| Quick loop, YAML blueprints | deferred — ticket 16 |
| Docker runner | deferred — ticket 13 (this machine cannot run Docker, GROUND-041) |

## Base verification record

| Command | Dir | Base result |
|---|---|---|
| `pnpm run check` | `C:/Hackathon/tkitchen` | first run FAIL (lint, format), both caused by this cut's own `CONTEXT.md` edits (new _Avoid_ words `digest`, `judge token` matched existing identifiers in `modules/lock/lib/adapters/lock-file.ts` and `sim/runner/plans-move-e2e-types.ts`; unformatted `CONTEXT.md`). Fixed in `CONTEXT.md` (avoid words changed, `oxfmt`); then `--job=lint` PASS, `--job=format` PASS; types, seams, structure, knip, canaries, tests, sim, web PASS in the full run. No pre-existing failures. |
