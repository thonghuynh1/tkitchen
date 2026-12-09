---
repo: F:/MyWork/tkitchen
slice: 5
parent_tickets: [09-plans-move-by-themselves]
covers_decisions: [D73, D75, D76, D77]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 5
- Plan: `.scratch/waiter-board/plans/09-plans-move-by-themselves.md` â†’ Step 1 `work-store-and-triggers` (walking skeleton)
- Originating ticket: `.scratch/waiter-board/wayfinder/09-plans-move-by-themselves.md#slice-5--plans-move-by-themselves`

## What to build

Upgrade `modules/plans` (`plan_schema` v1 â†’ v2) to own the full `plan_work` + `plan_run` lifecycle with SHA-256 run tokens, compare-and-set claiming up to `MAX_RUNS`, clean-slate orphan cleanup, and fresh-eyes `resume_from` rejection on `verifier`/`reviewer`. Add the `"dispatcher"` Trigger source (`run-finished:<runId>`) to `modules/triggers` while keeping `tkitchen notices` and `tkitchen export` git-only. Stand up the minimal real-SQLite DST harness `sim/plans-move.sim.ts` covering `INV-023`, `INV-024`, and `INV-026`.

Covers `09-plans-move-by-themselves/R3`, `R5`, `R7`, `R8 (INV-023)`, `R9 (INV-024)`, `R11 (INV-026)`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D73**: Minted 32-byte random `RUN_TOKEN` is never stored in plaintext; `plan_run.token_hash` stores `sha256(rawToken)` hex, scoped to `(work_id, plan_id, role, step_key)`. Lookup verifies active status (`starting` or `running`), `route planId === token.plan_id`, and role/step scope. Token is revoked immediately when the run transitions to `finished` or `failed`.
- **D75**: New Trigger source `"dispatcher"` with deterministic id `sha256("dispatcher-run-finished\0" + runId)`, `threads: ["board:<cardId>"]`, `actor: "dispatcher"`, `human: false`, `addressed: null`, `meta: { cardId, planId, workId, runId, role, stepKey, outcome: "clean" | "concern" | "failed", concern: string | null }`. Existing `source = 'git'` filters in `tkitchen notices` and `tkitchen export` stay untouched.
- **D76**: `plan_schema` upgrades v1 â†’ v2 in one `BEGIN IMMEDIATE` transaction (`PRAGMA user_version` untouched), adding `plan_run`. `claimNextWork(maxRuns, ...)` uses atomic CAS `requested â†’ starting` only when active (`starting`/`running`) runs < `maxRuns`. `failOrphanedRuns(at)` marks every `starting`/`running` run `failed`, revokes its token, and releases any `plan_step_run` hold held by that run's session. `enqueueWork` rejects `resume_from` when `role` is `"verifier"` or `"reviewer"` (`INV-020`).
- **D77 / Global constraints**: Pure `lib/` uses only `node:crypto`; callers pass `at` (`Clock`) and `ids` (`Ids`); avoid all `CONTEXT.md` `_Avoid_` words (`worker`, `result`, `event`, `handler`, `message`, `target`, `parent`, `sync`, `channel`) in code identifiers (`local/context-terms`).

### Schema (`plan_schema` v2)

```sql
CREATE TABLE IF NOT EXISTS plan_run (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES plan_work(id),
  plan_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('planner','verifier','implementer','reviewer')),
  step_key TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  handle TEXT,
  status TEXT NOT NULL CHECK (status IN ('starting','running','finished','failed')),
  outcome TEXT CHECK (outcome IN ('clean','concern','failed')),
  concern TEXT,
  session_file TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  trigger_emitted_at TEXT
);
CREATE INDEX IF NOT EXISTS plan_run_by_work ON plan_run(work_id);
CREATE INDEX IF NOT EXISTS plan_run_by_status ON plan_run(status);
```

### Files

- `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/contract.ts`, `modules/plans/lib/adapters/sqlite-plan-store.ts` (and focused sibling helpers to stay under 800 lines), `modules/plans/tests/work-runs.test.ts`.
- `modules/triggers/lib/trigger.ts`, `modules/triggers/lib/adapters/store.ts`, `modules/triggers/tests/dispatcher-trigger.test.ts`.
- `sim/plans-move.sim.ts` (real temp-dir SQLite `kitchen.db`, strict close + cleanup in `finally`).

## Acceptance criteria

- [x] Opening `SqlitePlanStore` on a v1 `kitchen.db` upgrades `plan_schema` to v2 idempotently without losing existing plan rows or touching `PRAGMA user_version`.
- [x] `enqueueWork` is idempotent on `requested_by` + `plan_work_one_open` unique index and refuses `resume_from` on `verifier` and `reviewer` roles.
- [x] `claimNextWork` enforces `MAX_RUNS` atomically: two concurrent callers racing on 1 requested row claim at most 1 run, and active runs never exceed `MAX_RUNS` (`INV-023`).
- [x] `authenticateRunToken` rejects unknown or revoked tokens (`401` kind) and rejects `route planId !== token.plan_id` or wrong role/step (`403` kind) (`INV-024`).
- [x] `finishRun` and `failOrphanedRuns` revoke the run token and release any held `plan_step_run` session in the same transaction (`INV-026`).
- [x] `DispatcherTrigger` (`source: "dispatcher"`, `runFinishedTriggerId(runId)`) round-trips through `KitchenStore` with `INSERT OR IGNORE` deduplication, while `tkitchen notices` and `tkitchen export` remain byte-identical.
- [x] `sim/plans-move.sim.ts` runs seeded DST on real temp-dir SQLite (cleaning up its temp dir completely) and holds `INV-023`, `INV-024`, and `INV-026`; fails when guards are relaxed.
- [x] `pnpm run check --job=lint`, `--job=types`, `--job=tests`, `--job=sim` exit 0.

## QA evidence

- Reviewed commit: `90d0c87503f1a88e60a65dadde9bdf48c9fde309`
- Verdict: fail. Replaying a terminal request with a new ID queues it again, and clean-slate cleanup leaves an interrupted review stuck in `in_review` without a holder. Explicit step checks accept null-scoped tokens; the SQLite DST missed a relaxed role/step guard and leaked its directory on an injected exception.
- Reproduction scripts, logs, and passing checks: `F:/MyWork/tkitchen/.verification-evidence/issue-25-qa-90d0c875/report.md`

### Repair re-review

- Reviewed commit: `29fa96f3c2ce3a772216e36742d967440946bc9c`
- Verdict: fail. The prior replay, review hand-back, step-scope, and operation-exception probes now pass. DST still skips the second SQLite close and directory removal when the first close throws. Two unmodified baseline sweeps also recorded cleanup violations; later sweeps passed.
- Reproduction and passing checks: `F:/MyWork/tkitchen/.verification-evidence/issue-25-qa-29fa96f3/report.md`

### Second repair re-review

- Reviewed commit: `a1d5066a96695a22e0d2fe95c6c34d173a137175`
- Verdict: pass. The seed-42 close-fault replay closed both SQLite connections and left no seed files, with and without a preceding operation exception. The 300-seed SQLite sweep had zero violations and no sim leftovers. The proven gate and unit checks replayed successfully.
- Evidence and replay commands: `F:/MyWork/tkitchen/.verification-evidence/issue-25-qa-a1d5066a/report.md`

## Status update (eng28, 2026-12-09)

Closed on independent QA pass: qa25 passed at `a1d5066a` (see `.scratch/waiter-board/handoff-eng28.md`). At eng28 HEAD the plans-move DST re-ran clean (`DST_SEEDS=300`, `violations=0`, INV-023/INV-024/INV-026 counters identical to the handoff) and the full test suite passed. Evidence: `C:/Hackathon/tkitchen/.verification-evidence/eng28/`.
