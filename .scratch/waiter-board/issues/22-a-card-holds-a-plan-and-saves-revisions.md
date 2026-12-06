---
repo: C:/Hackathon/tkitchen
slice: 4
parent_tickets: [08-a-card-holds-a-plan]
covers_decisions: [D50, D52, D55, D56, D61, D62, D65, D66, D67]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 4
- Plan: `.scratch/waiter-board/plans/08-a-card-holds-a-plan.md` → Step `plan-revisions` (walking skeleton)
- Originating ticket: `.scratch/waiter-board/wayfinder/08-a-card-holds-a-plan.md`

## What to build

A new module, `modules/plans`. A Board card can hold one open plan, kept in the host's `kitchen.db` through the module's own `SqlitePlanStore` connection. A plan is optional: a card without one is plain chat. Every save stores the whole plan (body and ordered steps) with the SHA-256 hash of its canonical JSON:

- a save on a stale base is a `conflict` and writes nothing;
- the same hash is `unchanged`;
- otherwise the revision rises by one and the plan goes back to `draft`.

Bad step keys, duplicate keys, unknown dependencies and cycles are refused, and every error is named. Covers R1, R2, R3, R10 (INV-016) and R13 (INV-019).

Nothing at runtime calls the module yet (D62). Do not edit `modules/triggers` or `modules/judge` (D67): slice 3 still owns them.

## Implementation map

### Accepted decisions (carry verbatim)

- **D50**: `modules/plans` keeps its tables in `kitchen.db` through its own `SqlitePlanStore` connection, opened with WAL and `busy_timeout` 5000.
  - Tables are created with `CREATE TABLE IF NOT EXISTS`, and `plan_schema(version INTEGER NOT NULL)` = 1 is written in the same single `BEGIN IMMEDIATE`. That transaction is retried on busy like `KitchenStore.inTx`: 200 attempts, then the error is thrown.
  - `PRAGMA user_version` is never read or written; it belongs to `KitchenStore`.
  - `KitchenStore`'s version-0 path creates only its own table names, so opening plans first does not break it.
- **D52**: at most one plan per card that is neither `closed` nor `skipped`, enforced by a partial unique index. Ended plans stay readable. The Host owner or the judge opens a plan; the router and agents cannot (D61).
- **D55**: the revision is `{ body: string, steps: PlanStepDraft[] }`, with `PlanStepDraft = { key, title, repo, dependsOn: string[], substeps: string[] }` and steps in plan order.
  - The hash is the SHA-256 hex of canonical JSON: keys sorted, steps in order, `dependsOn` as written.
  - `plan_revision` rows are immutable. A save records `written_by_session`.
- **D56**: step definitions are stored per revision in `plan_step`.
  - Keys match `^[a-z0-9]+(-[a-z0-9]+)*$` and are unique within a revision.
  - Dependencies name a step of the same revision and are acyclic.
- **D61**: `Actor = { kind: "owner"; id: UserId } | { kind: "judge"; sessionId; onBehalfOf?: UserId } | { kind: "router" } | { kind: "agent"; sessionId }`. The caller proves ownership.
- **D65**: store methods take `at` from the caller's `Clock`; ids come from platform `Ids`. Pure `lib/` may import `node:crypto` only.
- **D66**: table names start with `plan_`. Names avoid every `CONTEXT.md` _Avoid_ word (`event`, `result`, `worker`, `handler`, `message`, `target`, `parent`, `sync`, `channel` …), hence `SaveOutcome`, not `SaveResult`.

### Tables (this issue)

```sql
CREATE TABLE IF NOT EXISTS plan_schema (version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, repo TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','approved','skipped','closed')),
  current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER,
  skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT,
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS plan_one_open_per_card ON plan(card_id) WHERE status NOT IN ('closed','skipped');
CREATE TABLE IF NOT EXISTS plan_revision (plan_id TEXT NOT NULL REFERENCES plan(id), number INTEGER NOT NULL, body TEXT NOT NULL,
  hash TEXT NOT NULL, written_by_session TEXT, written_by TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plan_id, number));
CREATE TABLE IF NOT EXISTS plan_step (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL,
  title TEXT NOT NULL, repo TEXT, depends_on TEXT NOT NULL, substeps TEXT NOT NULL, PRIMARY KEY (plan_id, rev, key));
```

`card_id` is plain text: cards live in `board.db`, so no foreign key can reach them. The judge tables work the same way.

### Contracts

```ts
// modules/plans/lib/contract.ts
export interface PlanStore {
  open(input: { id: string; cardId: string; repo: string | null; by: Actor; at: string }): "opened" | "refused";
  save(input: { planId: string; baseRev: number; draft: PlanDraft; by: Actor; incorporates: number[]; at: string }): SaveOutcome;
  load(planId: string): Plan | null;
  openPlanFor(cardId: string): Plan | null;
}
export type SaveOutcome =
  | { kind: "created" | "unchanged"; rev: number }
  | { kind: "conflict"; currentRev: number }
  | { kind: "invalid"; errors: string[] }
  | { kind: "refused"; reason: string };
// pure: planHash(draft): string; checkSteps(steps): string[]; applySave(plan, input): SaveOutcome & { next?: Plan }
```

Files: `modules/plans/{index.ts,adapters.ts}`, `lib/{contract.ts,revisions.ts}`, `lib/adapters/sqlite-plan-store.ts`, `tests/{revisions.test.ts,sqlite-plan-store.test.ts}`. Also export from the root `index.ts`, and add `plans` to `docs/MODULES.md` "Modules today" with the note "no `run.ts` wiring yet".

The adapter takes an optional `PlanStoreFaults { at(point: "after-begin" | "before-commit" | "after-commit"): void }`. It does nothing in production; issue 24's sim throws from it.

## Acceptance criteria

- [ ] The step checks name every error.
  - Run: `pnpm vitest run modules/plans`
  - Test: `revisions.test.ts` → `checkSteps`
  - Expected: one error for each of: a bad key, a duplicate key, an unknown dependency, a 2-step cycle, a 3-step cycle. A valid list gives `[]`.
- [ ] The hash is canonical.
  - Test: `revisions.test.ts` → `planHash`
  - Expected: JSON key order and whitespace do not change the hash; step order does.
- [ ] `applySave` follows D55.
  - Expected:
    - the first save on rev 0 with base 0 is `created` 1;
    - a stale base is `conflict`;
    - the same hash is `unchanged`;
    - a new hash from `approved` goes to `draft` and keeps `approved_rev`;
    - a save on `closed` or `skipped` is `refused`.
- [ ] Round trip on real SQLite.
  - Test: `sqlite-plan-store.test.ts`
  - Expected: open and save, then `load` through a second `SqlitePlanStore` on the same file, returns the revision, steps and hash.
- [ ] A stale save writes nothing (INV-016).
  - Expected: after a `conflict`, every row in `plan`, `plan_revision` and `plan_step` is byte-identical.
  - Fails when: the base check runs outside the transaction.
- [ ] One open plan per card (INV-019).
  - Expected: a second `open` on a card with an open plan is `refused`; `open` by a router or agent actor is `refused`.
- [ ] Two stores share one file.
  - Expected: `SqlitePlanStore` and `KitchenStore` open on one file in either order, starting from a fresh file, a `user_version` 1 file and a `user_version` 2 file. `user_version` stays as `KitchenStore` set it.
  - Expected: two `SqlitePlanStore` opened in turn on a fresh file create the tables once.
- [ ] `pnpm run check` ends `RESULT: PASS`.

## Blocked by

- None. Slice 3 issues 12–21 may still be open: this issue adds files only, plus one export line in the root `index.ts` and one row in `docs/MODULES.md`.

## Independent QA

Verdict: fail at `afe3d5de5c9ac96ac81da516b47a860f308eebab`. A single save with `a → b → a` and `c → d → e → c` is refused without writes, but names only the first cycle. R3 requires naming every step error. The 20 focused tests and full gate passed; the existing tests check the two cycles in separate drafts.

Reproduce the original finding with `node --experimental-strip-types .verification-evidence/issue22/q22-repro.mjs`. Report: `.verification-evidence/issue22/q22-verification.md`.

Re-review verdict: fail at `56ef1b5165d4126b04f7f20cff57d480a0d597af`. The original disconnected-cycle reproduction now passes. Overlapping cycles still hide a cyclic step: for `a → b`, `a → c`, `b → a`, and `c → b`, only `a → b → a` is named. Removing `a → b` reveals `a → c → b → a` on the next save. Both rejected saves leave all plan rows unchanged.

Reproduce with `node --experimental-strip-types .verification-evidence/issue22/q22-overlapping-cycles.mjs`. Report: `.verification-evidence/issue22/q22-re-review-56ef1b5.md`.

Re-review verdict: fail at `78e6b634e074abc32208a1131f698b412aea98ca`. Both cycle-diagnostic reproductions now pass. A valid 48-step plan with 93 links times out in the bounded SQLite probe when dependencies are listed later in plan order, because validation enumerates acyclic paths while holding the write transaction. The same graph saves when dependencies are listed first.

Reproduce with `node --experimental-strip-types .verification-evidence/issue22/q22-acyclic-save.mjs dependency-last`. Report: `.verification-evidence/issue22/q22-re-review-78e6b63.md`.

Re-review verdict: fail at `c7da777cc82c9aa430b773c073e2b1059913f4af`. All prior reproductions now pass. Adding one bad dependency to the repaired 48-step acyclic fixture makes the real save time out twice instead of returning `invalid`. The same fixture without the added dependency saves, and a 48-step single-cycle control is refused. The validator still enumerates every simple circuit in a cyclic component while holding the write transaction.

Reproduce with `node --experimental-strip-types .verification-evidence/issue22/q22-cyclic-save-budget.mjs`. Report: `.verification-evidence/issue22/q22-re-review-c7da777.md`.

Re-review verdict: pass at `0c1053766fa08a7aea3716b77fa8c030eb0662bb`. Both formerly stalled saves return `invalid` under the unchanged watchdog. A separate SQLite check confirms the diagnostics cover all 94 dependency links and that all plan rows stay unchanged. All earlier probes pass; the full gate and test suite have passing records at this commit.

Report: `.verification-evidence/issue22/q22r-review-0c10537.md`.
