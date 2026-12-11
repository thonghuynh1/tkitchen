---
repo: C:/Hackathon/tkitchen
step: agents-dst-and-real-run
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D82, D83, D84, D87, D89, D99]
status: closed
blocked_by: [30-verifier-findings-and-hard-block, 31-stored-session-resume, 32-judge-chat-budget-and-gate, 33-work-pauses-and-run-limits]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `agents-dst-and-real-run` (AFK part)
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

A seeded simulation on real SQLite holds every slice-6 rule under faults, and its two traces conform to the design models.

Covers `10-agents-plan-a-card/R15–R22`, `INV-029..INV-034`, `PRG-006`, `PRG-007`.

## Implementation map

- `sim/agents-plan.sim.ts` (new), `sim/runner/agents-plan-runner.ts` (new), `sim/runner/agents-trace.ts` (new); precedent `sim/plans-move.sim.ts`, `sim/runner/plans-move-*.ts`.
- Seams: virtual clock, seeded ids, scripted `JudgeRunner`, fake launcher (launch rejection, exit code, error text, hang), real temp-dir SQLite (`kitchen.db` + `board.db`, strict close, temp root removed).
- Fault matrix: verifier clean/warning/blocker; three blocked in a row; owner answer; program switch; context ≥ 200k; upload > 20 MB; setup failure at launch and at exit; hang past 2 h; injected other-card read; call after grant expiry; reads past the 60k budget; crash between `decide` commit and replay.
- Oracles on store rows (independent of the models): INV-029 (no pending/approved plan with an open blocker), INV-030 (`resumeFrom` set only for same program and context under cap), INV-031 (escalation only with an open blocker), INV-032 (no run claimed while paused; 3 failures pause), INV-033 (gate never returns another card), INV-034 (gate tokens ≤ 60,000 per session), PRG-006, PRG-007 (every started run ends within the seed's horizon).
- Trace export: `DST_TRACE_OUT=<dir>` writes two files, `<dir>/agents-plan.jsonl` and `<dir>/agents-guard.jsonl`, each starting at its model's `init`, checked with `--partial-state`:
  - `<dir>/agents-plan.jsonl` → `.scratch/waiter-board/model/agents-plan.mjs`. `status`: `pending_approval` from `plan.status`; `escalated` from the moment the "blocker needs you" escalation is posted (third blocked validation emits `verifyBlocker`, the post emits `escalate`) until the owner's decision; else `draft`. `verified`/`blocker`/`warning` from the current revision's validation and findings. `streak` = blocked validations in a row, kept across saves, reset by a clean or warning-only validation or the owner's decision. `answers` = escalation decisions. `run` = planner running. `executor`/`storedExec`/`ctxBig` from the worker program and the last stored session. `resumed` = `resumeFrom` set. A refused `force_submit` emits `forceSubmitRefused` with no write; an owner escalation answer emits `ownerAnswers` then `judgeRevise`.
  - `<dir>/agents-guard.jsonl` → `agents-guard.mjs`. `run`, `starts`, `fails` since the last lift, `cardPaused`/`hostPaused` from `work_pause`, `retries` = unpause moves, `grantLive`, `used` = gate tokens rounded up to 20k units (1 after the prompt; `judgeRead` emitted only when a read raises the unit), `injected` = other-card read refused, `lateCalled` = call after expiry refused; a launch rejected on a setup cause emits `launchRejected`; a budget refusal emits `readRefused`.
  - Not projected (model-only, checked by the oracles above): `rev`, `execChanged`, `resumeBad`, `startedPaused`, `wrongCard`, `overBudget`.

## Acceptance criteria

- [x] Sweep
  - Run: `DST_SEEDS=300 DST_TRACE_OUT=.verification-evidence/slice-6/traces pnpm exec vitest run --config vitest.sim.config.ts sim/agents-plan.sim.ts`
  - Expected: 0 violations, temp root empty; armed floors each hit at least once across the sweep (blocked three in a row, program switch, ≥ 200k, setup failure at launch, 2 h stop, budget refusal, other-card read); the sweep fails if a floor is missed
  - Fails when: any oracle is removed or a fault is not injected (floor check)
- [x] Replay
  - Run: `DST_SEED=<a failing seed> pnpm exec vitest run --config vitest.sim.config.ts sim/agents-plan.sim.ts`
  - Expected: the same schedule and result as in the sweep
  - Fails when: "Replay" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Plan-model conformance
  - Run: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-plan.mjs --trace <dir>/agents-plan.jsonl --partial-state --require-actions verifyClean,verifyWarning,verifyBlocker,submit,forceSubmitRefused,judgeRevise,plannerSaveSmall,plannerSaveBig,changeProgram,escalate,ownerAnswers`
  - Expected: conforms; every action seen across the seed traces taken together
  - Fails when: "Plan-model conformance" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Guard-model conformance
  - Run: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-guard.mjs --trace <dir>/agents-guard.jsonl --partial-state --require-actions startRun,launchRejected,finishClean,failOther,deadlineKill,failSetup,ownerRetry,judgeSearch,judgeRead,readRefused,injectedOtherCard,grantExpires,callAfterExpiry`
  - Expected: conforms; every action seen across the seed traces taken together
  - Fails when: "Guard-model conformance" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Gate
  - Run: `pnpm run check`
  - Expected: `RESULT: PASS`
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## QA review

- **Verified at `71dffffcbd42793aa758ad9d8692d159b4e1e877`.** Seed 5 ties the `escalate` trace to a persisted waiter post before the owner's answer. Removing INV-029 or PRG-007 in memory makes the guard-break test fail for the corresponding injection.
- The 300-seed sweep, seed-42 replay, both conformance checks, and the commit-pinned gate passed. See the [independent re-review](../../../.verification-evidence/qa34b-71dffff/review.md).

## Blocked by

- Local: `30-verifier-findings-and-hard-block.md` (findings rows, escalation decisions), `31-stored-session-resume.md` (`plan_run` session facts, `resumeFrom`), `32-judge-chat-budget-and-gate.md` (`JudgeGate` refusals and meter), `33-work-pauses-and-run-limits.md` (`work_pause`, `RunLauncher` report). Each projected field above reads a producer's real rows; the conformance ACs fail if any producer is stubbed.
