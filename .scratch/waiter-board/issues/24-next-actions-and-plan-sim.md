---
repo: C:/Hackathon/tkitchen
slice: 4
parent_tickets: [08-a-card-holds-a-plan]
covers_decisions: [D60, D63, D64]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 4
- Plan: `.scratch/waiter-board/plans/08-a-card-holds-a-plan.md` → Step `plan-brain`
- Originating ticket: `.scratch/waiter-board/wayfinder/08-a-card-holds-a-plan.md`

## What to build

For any plan, `nextActions` lists what should happen next and who does it: a person, the router or the judge. One predicate, `isLegal`, decides every command, and `checkMoves` refuses any list containing an illegal move. The board's future read model, `PlanStore.view(cardId)`, returns the plan with its actions. The `plan_work` table exists for ticket 09, but nothing writes it yet.

A seeded simulation, run on real SQLite with crash points, finds no state where the brain and the store disagree. Covers R8, R9, R11 (INV-017), R17 (PRG-004), and the DST half of INV-016..022.

## Implementation map

### Accepted decisions (carry verbatim)

- **D60**: `nextActions` is the to-do list, in Mimer's order:
  - `closed` or `skipped` → none.
  - Each open question → `answer_question` (person).
  - `pending_approval` → `approve` (person).
  - `draft` with no open question → one planning action, by priority:
    1. escalated → `decide_escalation` (person);
    2. no revision → `plan` (judge);
    3. last revision rejected, or an answer not incorporated → `revise` (judge);
    4. current revision not validated → `verify` (router);
    5. validation `not_ready` → `revise` (judge);
    6. else → `submit` (router).
  - `approved` and not handed over → `hand_over` (person).
  - Whenever a revision is handed over, per step of that revision in plan order:
    - `pending` with dependencies settled → `implement` (router);
    - `ready_for_review` → `review` (router);
    - `changes_requested` → `rework` (judge);
    - `awaiting_merge` → `merge` (person, on GitHub; the store's `merged` is then the router's);
    - `failed` → `step_failed` (person: `retry` or `close`).
  - `approved` with every step `done` → `close` (router).

  `isLegal` is the one legality predicate. It covers every to-do action for its taker, plus standing commands that the to-do list does not show:
  - owner: `reject`, `force_submit`, `skip`, `close`, `release`, `retry`;
  - judge: `replan`, `question`, `answer` (with an open question), `instruct` (on a step not `done`);
  - the D57 step arrows, for their actors.

  Work-request moves (`plan`, `revise`, `rework`, `instruct`, `verify`, `implement`, `review`) are only checked here; writing their work rows is ticket 09/10. `reply` and `escalate` stay the judge module's chat moves (`JudgeMove`). `pr_reply` is phase 6.

  `checkMoves` refuses a router move sent by the judge, and a judge move sent by the router. It checks each move against the state the earlier moves leave, so `answer` then `revise` is legal in one call (Q13). It applies all of the moves or none.
- **D63**: placeholders.
  - `plan_work(id, plan_id, role, step_key, rev, executor, resume_from, brief, requested_by, status, requested_at)`, with a unique index on `(plan_id, role, coalesce(step_key, ''), rev)` for `status IN ('requested','starting','running')`. Nothing writes it.
  - `PlanStore.view(cardId): PlanView | null`, with `PlanView = { plan, revision, steps: { def, run }[], questions, validation, actions: NextAction[] }`.
- **D64**: proof is model+dst. The design model is `.scratch/waiter-board/model/plans.mjs`, which has a `planning` part and a `running` part, both sequenced in `waiter-board.mjs`. This issue adds `sim/plans.sim.ts` on real SQLite with crash points.

### Contracts

```ts
export type NextAction = { kind: NextActionKind; takenBy: "person" | "router" | "judge"; stepKey?: string; question?: number };
export function nextActions(plan: PlanState): NextAction[];
export function isLegal(plan: PlanState, action: PlanCommand, actor: Actor): { ok: true } | { ok: false; reason: string };
export function checkMoves(plan: PlanState, moves: PlanMove[], taker: "router" | "judge"): { ok: true } | { ok: false; reason: string };
// judge PlanMove kinds: plan | revise | replan | instruct | rework | question | answer
// router PlanMove kinds: verify | submit | implement | review | merged | close
```

Files:
- `modules/plans/lib/{next-actions.ts,check-moves.ts}`;
- `modules/plans/tests/{next-actions,check-moves,brain-agreement}.test.ts`;
- `modules/plans/tests/fixtures/model-states.json`;
- `sim/plans.sim.ts`, `sim/runner/plans-runner.ts`.

Generate the fixture from the design model:
1. Enumerate the reachable states of `planning` and `running` in `.scratch/waiter-board/model/plans.mjs`.
2. Write each state's `cur(s)` plan projection as JSON, and commit the result.
3. Write the script you used beside the model as `.scratch/waiter-board/model/plans-states.mjs`.

## Acceptance criteria

- [x] The brain follows D60.
  - Run: `pnpm vitest run modules/plans`
  - Test: `next-actions.test.ts`
  - Expected: one table row per D60 rule, in order, each with its `takenBy`. The list is empty for `closed` and `skipped`; an open question hides the planning action; dropped step keys are absent.
- [x] `checkMoves` follows D60.
  - Test: `check-moves.test.ts`
  - Expected: every move kind is tested both legal and illegal for the judge. A router move sent by the judge is refused, and one illegal move refuses the whole list. `answer` then `revise` passes in one list.
- [x] The brain and the store agree (INV-017).
  - Test: `brain-agreement.test.ts`
  - Expected: for every state in `model-states.json`:
    - every to-do action is `isLegal` for its taker;
    - every `act`/`stepAct` command is `done` exactly when `isLegal` is ok;
    - every work-request move passes `checkMoves` exactly when `isLegal` is ok.
  - Fails when: a guard is added to only one of `nextActions`, `isLegal` or the store.
- [x] The read model and the placeholder table (R9).
  - Test: `sqlite-plan-store.test.ts`
  - Expected: `view` on a card returns `null` with no plan, the plan and its actions with an open plan, and `null` with only closed or skipped plans.
  - Expected: a second open `plan_work` row for the same plan, role, step and revision is refused; a new row is allowed once the first is `ended`.
- [x] DST sweep.
  - Run: `pnpm test:sim sim/plans.sim.ts` with `DST_SEEDS=300` (PowerShell: `$env:DST_SEEDS=300`)
  - Expected: it passes. Replay one seed with `DST_SEED=<n>`.
  - The sim:
    - opens two `SqlitePlanStore` connections on one real file per seed;
    - runs random fresh and stale saves, plan commands and step commands;
    - throws `CrashError` from `PlanStoreFaults` at `after-begin`, `before-commit` and `after-commit`, then closes the crashed connection (rolling back and freeing its lock) and reopens it;
    - checks INV-016..022 after every command;
    - asserts that every crash point was hit at least once across the sweep;
    - finally drives to-do actions from the last state until `closed` (PRG-004).
  - Seeds are read from `DST_SEED` / `DST_SEEDS` like `sim/runner/judge-runner.ts`.
- [x] `pnpm run check` ends `RESULT: PASS`.

## Independent QA

- `verdict: fail` at `33ebdbcd18ae9752be8b9018873ac2d061285792`.
- The checker accepts an answer on an old question after `replan`; a two-connection `view` can return a revision and actions that never coexisted; the simulation cannot finish a step whose `start` committed just before a crash. The 86 plan tests and ordinary 300-seed sweep passed.
- Reproductions and proof limits: `F:/MyWork/tkitchen/.verification-evidence/issue24/q24b-review.md`.

- Repair round 1 (e24b): `checkMoves` now simulates `replan` as Q2's close and open, so moves after it see an empty plan (an `answer` on an old question is refused). `PlanStore.view` reads everything in one WAL read transaction; a test lands a second connection's save between its reads. The sim's close driver resumes a step whose `start` or `review_start` committed before a crash. The sim compares `isLegal` with the real `act`/`stepAct` outcome on every command, checks invariants after every driver command, and INV-018 now catches a deleted run. `brain-agreement.test.ts` records a reviewer on `in_review` runs and exercises accepted verdicts. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/e24b-repair-verification.md`.

- Independent re-review: `verdict: fail` at `2a8754b021ad339fbf4126b89da9e5c78e98dc66`. Replan, the SQLite snapshot, and both in-flight crash schedules passed. Router preflight still accepts `submit` when the to-do list offers only `verify`. The per-fixture SQLite comparison and per-command close-driver checks remain incomplete. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/q24b-rereview.md`.

- Repair round 2 (e24b): `checkMoves` also requires each listed move (`plan`, `revise`, `rework`, `verify`, `submit`, `implement`, `review`, `merged`, `close`) to be on the to-do list of the state the earlier moves leave, so the router can no longer submit an unvalidated revision in a batch while the store still accepts the direct command. `brain-agreement.test.ts` now seeds each model state into an in-memory `SqlitePlanStore` (`tests/seeded-store.ts`): every state round-trips through SQLite unchanged, every eighth state runs the full `act`/`stepAct` matrix on the real store against `isLegal`, and every state's moves match the to-do list both ways. The sim's close driver goes through `driveStore`, which runs the INV-017 comparison and the invariant checker (INV-018 for saves) around every command, `open` included. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/e24b-repair2-verification.md`.

- Independent re-review, round 2: `verdict: fail` at `368599e3589929107f1710cc7ba880b2605a0abd`. Router preflight and the close-driver fixes passed. I counted 7,703 SQLite round trips but only 963 states on which `act` or `stepAct` ran; the required comparison is for every fixture state. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/q24b-round2-review.md`.

- Repair round 3 (e24b): `brain-agreement.test.ts` now runs the full `act`/`stepAct` matrix on the real in-memory `SqlitePlanStore` for every one of the 7703 model states, not a sample (the test takes about 60 s and carries a 180 s timeout). Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/e24b-repair3-verification.md`.

- Independent re-review, round 3: `verdict: pass` at `2c089147b082b0fe828e8b653b57c672b1d96e77`. The actual SQLite matrix exercised all 7,703 fixture states with no agreement failures. The router, snapshot, replan, and both post-commit recovery regressions passed. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue24/q24b-round3-review.md`.

## Blocked by

- Local: `23-plan-and-step-transitions.md`. It provides `act`, `stepAct`, the step and question tables, and the guards that `isLegal` must agree with. Consumer: `brain-agreement.test.ts` and the sim. Proof: issue 23's transition tables still pass.
