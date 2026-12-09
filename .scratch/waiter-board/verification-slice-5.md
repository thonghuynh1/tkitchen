# Slice 5 verification — Plans move by themselves

## Acceptance brief

## Slice 5 — Plans move by themselves: acceptance brief

**Before this slice:** a card could hold a plan (slice 4), but nothing moved it: no worker, no CLI for workers, no automatic next step.
**After this slice:** `@waiter` decisions queue work rows, a dispatcher launches a local `pwsh` + `pi` worker that talks to a loopback-only, token-gated `tkitchen plan|work|question|step` API, and the router advances the mechanical steps with no judge call. Review found 11 defects on the promised paths, and FB-1…FB-7 break promised behavior.
**Tier:** Tier 2 integration plus `model+dst` for P1–P4, and Tier 1 for loopback isolation only. Accepted by the user as D78 (2026-12-09); the real-CLI seams belong to ticket 11.

```gherkin
Feature: Plans move by themselves on the waiter board

  # ❌ FAILED — integration + DST pass; probes s5-p4 and s5-p5 fail (FB-4, FB-5)
  Scenario: @waiter on a card with a plan queues at most one work row across a host crash
    Given a committed judge plan move whose reply post fails or whose host restarts at the outbox boundary
    When the outbox replays on retry or restart
    Then 1 work row and 1 reply (QA crash-boundary, 2000-seed DST),
      BUT after a coalesced enqueue finishes, replay queues a 2nd row (s5-p4),
      AND a failed startup replay lets a new judge + verifier run first (s5-p5)

  # ❌ FAILED — loopback isolation passes on the real CLI; FB-1, FB-2, FB-7 break the worker path
  Scenario: Worker runs in a local PowerShell terminal via loopback token-gated CLI
    Given `tkitchen board` started in an isolated home
    When a worker CLI calls the internal `/v1/tk/plans/:planId/...` routes
    Then the public port returns 404, a bogus token 401 and a cross-plan call 403 (real CLI + 13 tests),
      BUT a verdict without --rev validates an unseen revision (s5-p1),
      AND a rework run cannot take its step (s5-p2),
      AND a throw after a committed finish crashes the host (s5-p8 mechanical)

  # ❌ FAILED — 5 router tests pass; FB-3 blocks replacement work
  Scenario: Mechanical steps advance with zero judge calls
    Given a verifier marks rev 1 ready and finishes
    When the dispatcher emits run-finished:<runId>
    Then PlanRouter submits draft → pending_approval with 0 judge calls and 1 short note,
      BUT after a release or a failed run, no replacement work is queued (s5-p3)

  # ❌ FAILED — 25 dispatcher/router tests pass; FB-6 leaves the card silent
  Scenario: Killed terminal, concern, findings, or new open question wakes the judge
    Given a fake-launcher run that is killed, finishes with --concern, gets findings, or opens a question
    When the dispatcher follows the exit
    Then the token is revoked, the hold released and JudgeRouter woken,
      BUT the judge may answer with a plan move only and the card shows no Waiter entry (s5-p6)

  # ✅ VERIFIED — 21 integration tests + 2000-seed DST; Jev: skipped (deterministic hard_pass)
  Scenario: Host restart cleans up pre-crash runs and git-only readers stay untouched
    Given runs in starting/running before a simulated crash
    When the runtime starts again
    Then they are failed, tokens revoked, holds released, failure Triggers emitted; notices/export filter source='git'
```

- **Evidence:** `node .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` → `.verification-evidence/verify-tkitchen/20261209-094542-plans-move/` (summary `.scratch/waiter-board/evidence/slice-5-drive/summary.md`); probes in `.scratch/waiter-board/evidence/slice-5-probes/`; formal in `.scratch/waiter-board/evidence/slice-5-formal/`; QA at `1761d47` (same code) in `.verification-evidence/qa28-r3/`.
- **What this proves:** the designed paths work in integration against real SQLite and HTTP. The model holds INV-023..INV-027 and PRG-005, and 2000 DST seeds × 3 sweeps found 0 violations. Loopback isolation holds on the real CLI.
- **What this does not prove:** no real model, no real `pwsh`/`pi` worker, and no full real-CLI run (D-1). The DST never hit the paths of FB-2…FB-6. Restart readers were checked at the store filter, not by comparing CLI output byte for byte. The traces never hit `workerFinishConcern`. The combined model's mutant gate fails (FB-12).

### Review
- Spec — verdict without rev, `tk-step-ops.ts:84` → FB-1 queued
- Spec/State — rework hold, `tk-work-ops.ts:21` → FB-2 queued
- Spec/State — mechanical dedupe, `routing.ts:25` → FB-3 queued
- State — coalesced replay double row, `plan-work-store.ts:65` → FB-4 queued
- Spec — startup replay gate, `judge/lib/router.ts:177` → FB-5 queued
- Spec — silent escalation, `judge/lib/moves.ts:145` → FB-6 queued
- Standards — wake skipped + double response, `board-plans.ts:167` → FB-7 queued
- Standards — marker-failure wake, `dispatcher.ts:155` → FB-8 queued
- Standards — wake before publish, `judge/lib/router.ts:748` → FB-9 queued
- Standards — ProcessCrash swallowed at 3 sites → FB-10 queued
- Standards — sim close failures dropped, `plans-move-e2e-board.ts:80` → FB-11 queued
- Formal — combined mutants miss slice-5 properties → FB-12 queued
- Formal — unfiltered single-seed replay fails batch coverage → proof limit (harness; replay with `-t end-to-end`)
- Spec (b) — `.oxfmtrc.json:7` pins LF repo-wide, outside slice scope → kept by the user (2026-12-09)
- Standards — `process.getBuiltinModule` in `board-plans.ts:12-13` bypasses the import restriction with no listed opt-out → FB-13, fixed in indicate (unreviewed)

### Worth fixing — your pick

| FB | Finding | Origin | Harm | Jev | Your call |
|---|---|---|---|---|---|
| FB-1 | Verdict without seen rev accepted | slice | unread revision submitted | fix-now 0.98 | ? |
| FB-9 | Work starts before reply published | slice | live viewers miss reply | fix-now 0.98 | ? |
| FB-11 | Sim hides close failures | slice | proof integrity | fix-now 0.98 | ? |
| FB-12 | Combined mutants miss slice-5 rules | slice | proof integrity | fix-now 0.98 | ? |
| FB-2 | Rework run can't take its step | slice | plan stalls after review | fix-now 0.97 | ? |
| FB-6 | Escalation can leave card silent | slice | owner never told | fix-now 0.97 | ? |
| FB-7 | Finish can crash the host | slice | board process dies | fix-now 0.97 | ? |
| FB-10 | ProcessCrash swallowed | slice | crash sims less real | fix-now 0.97 | ? |
| FB-8 | Marker failure delays note 60 s | slice | late card update | fix-now 0.96 | ? |
| FB-4 | Replay launches a 2nd worker | slice | duplicate work | fix-now 0.92 | ? |
| FB-3 | No replacement after release/failure | slice | card idles | fix-now 0.82 | ? |
| FB-5 | Failed startup replay doesn't gate card | slice | decisions on stale plan | fix-now 0.42 — low confidence | **needs your pick** |

### Not covered by this slice
- Docker workers and image → deferred (phase 0 spike)
- Agent role guides, long-chat digests → [10 Agents plan a card](wayfinder/10-agents-plan-a-card.md)
- Board UI for plans, Work DAG → [11 The board runs a plan](wayfinder/11-the-board-runs-a-plan.md) / [06 Card shows its Work DAG](wayfinder/06-card-shows-its-work-dag.md)
- GitHub PR watcher → phase 6
- Real `@waiter` → plan on this host → issue 21 (HITL)

### Try it yourself
- `node .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` (isolated home, opens no window)
- `node .scratch/waiter-board/evidence/slice-5-probes/s5-p<n>.ts` per item

---

## Checkout

- `C:/Hackathon/tkitchen`, branch `feature/waiter-board`, HEAD `25e3c58`, clean code tree. Code is identical to `1761d47` (QA pass for issue 28). Base `7879b83`.
- Node 22.22.1, Windows 11. Private `TMP`/`TEMP` outside the checkout. Inside the checkout it breaks `config-file.test.ts:15`, which is an environment effect, not a defect.

## Requirements and results

| Req | Recipe | Command / evidence | Verdict |
|---|---|---|---|
| AC1 / D74 / INV-025 | QA crash boundary; DST; probes p4, p5 | `qa28-r3/crash-boundary.out.log`; `slice-5-formal/broad-2000.log`; `s5-p4`, `s5-p5` exit 1 | FAILED (FB-4, FB-5) |
| AC4 / D73 / INV-024/026 | `plans-move.mjs` P1 (real CLI); `tk-cli.test.ts`, `tk-server.test.ts`; probes p1, p2, p8 | `20261209-094542-plans-move/transcript.log`, `p1-integration.log` | Isolation PASS; worker path FAILED (FB-1, FB-2, FB-7) |
| AC2 / D75 / INV-027 | `plan-router.test.ts`, `board-plans-wiring.test.ts`; probe p3 | `p2-integration.log`; `s5-p3` exit 1 | FAILED (FB-3) |
| AC3 / D75 / PRG-005 | dispatcher + router tests; probe p6 | `p3-integration.log`; `s5-p6` exit 1 | FAILED (FB-6) |
| R7/R8 / D76 / INV-023 | dispatcher sweep tests, DST | `p4-integration.log`; `broad-2000.log` (restarts 6630, cap 3482) | PASS (hard_pass) |
| AC5 / D72 | `local-terminal-pi.test.ts` (scripted stand-in in a visible `pwsh`) | in `pnpm run check` | PASS (Tier 2) |
| D77 | model, mutants, DST 2000, traces | `slice-5-formal/*.log` | model/DST/trace PASS; combined mutants FAILED (FB-12); sim close FB-11 |
| Gate | `pnpm run check` | `.verification-evidence/verify-tkitchen/20261209-094542-plans-move/gate-retry.log` | `RESULT: PASS` |

Formal details: `plans-move.mjs` covers 87 states and kills 7/7 mutants. Combined `waiter-board.mjs` covers 60,633 states and passes all properties. Combined `--mutants` fails its coverage gate. DST at 2000 seeds × 3 sweeps found 0 violations (482 s). Traces conform for seeds 1, 7, 11, 42 and 1234, with 13/14 actions seen. Regression: plans 300 seeds and judge 300 seeds, 0 violations each.

Failing at Base: none recorded.

Status: **AWAITING_FEEDBACK_FIXES** — user picked fix now for FB-1..FB-12 and accepted D-1 as D78 (Tier 2 for P1–P4) on 2026-12-09; both judgement calls settled (LF pin kept; FB-13 fixed in indicate).
