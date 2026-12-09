# Coverage ledger — Slice 5 (Plans move by themselves)

- Slice: 5
- Cut: 2026-12-08
- Base: `F:/MyWork/tkitchen` @ `7879b8348654e3d75c05eac8d7fe9fdc1909346a` (with Ticket 09 planning/model/CONTEXT.md updates in working tree)
- Source plan: `.scratch/waiter-board/plans/09-plans-move-by-themselves.md`
- Source brief: `.scratch/waiter-board/brief.md`
- Originating ticket: `.scratch/waiter-board/wayfinder/09-plans-move-by-themselves.md`
- Cutting gate: `ALLOW` (recorded in `.scratch/waiter-board/ledger.md`, zero open contracts, only unrelated HITL issues 06 & 21 open)

| Spec / Decision / Invariant | Owning issue(s) |
|---|---|
| `brief.md` AC1 / `R1` / `D74` / `INV-025` (judge plan-move outbox replay, 1 work row across crash) | `28-plan-router-judge-outbox-and-board-wiring.md` |
| `brief.md` AC2 / `R5` / `R6` / `D75` / `INV-027` (`"dispatcher"` Trigger, mechanical pass 0 judge calls, git-only readers) | `25-work-store-and-dispatcher-triggers.md`, `28-plan-router-judge-outbox-and-board-wiring.md` |
| `brief.md` AC3 / `R6` / `D75` / `PRG-005` (failure/concern/findings/new open question wakes judge) | `27-dispatcher-and-local-terminal-pi-launcher.md`, `28-plan-router-judge-outbox-and-board-wiring.md` |
| `brief.md` AC4 / `R3` / `R4` / `D73` / `INV-024` / `INV-026` (loopback `/v1/tk/plans/:planId/...`, `sha256(RUN_TOKEN)`, CLI verbs, kill releases hold) | `25-work-store-and-dispatcher-triggers.md`, `26-loopback-tk-api-and-cli.md`, `27-dispatcher-and-local-terminal-pi-launcher.md` |
| `brief.md` AC5 / `R2` / `D72` (`RunLauncher` port + `LocalTerminalPiLauncher` `pwsh` + interactive `pi` + PID) | `27-dispatcher-and-local-terminal-pi-launcher.md` |
| `R7` / `R8` / `D76` / `INV-023` (clean-slate restart sweep, `MAX_RUNS = 3`, concurrent round CAS, `resume_from` guard) | `25-work-store-and-dispatcher-triggers.md`, `27-dispatcher-and-local-terminal-pi-launcher.md` |
| `D77` (`model+dst`: `plans-move.mjs` 7/7 mutants + `sim/plans-move.sim.ts` + `--trace` conformance) | `25-work-store-and-dispatcher-triggers.md`, `27-dispatcher-and-local-terminal-pi-launcher.md`, `28-plan-router-judge-outbox-and-board-wiring.md` |

## Close-out (2026-12-09)

All five issues owning the rows above are closed and QA accepted.

| Issue | Status | QA evidence |
|---|---|---|
| `25-work-store-and-dispatcher-triggers.md` | closed | merged with slice 5 |
| `26-loopback-tk-api-and-cli.md` | closed, QA passed at `536f187` re-review | merged with slice 5 |
| `27-dispatcher-and-local-terminal-pi-launcher.md` | closed | merged with slice 5 |
| `28-plan-router-judge-outbox-and-board-wiring.md` | closed, QA passed at `1761d47` (after fails at `beefd86` and `29f2bd4`) | `C:/Hackathon/tkitchen/.verification-evidence/qa28-r3/verdict.md` |

Slice 5 branch `feature/waiter-slice-5` is merged into `feature/waiter-board`.
