---
repo: C:/Hackathon/tkitchen
slice: 4
parent_tickets: [08-a-card-holds-a-plan]
covers_decisions: [D53, D54, D57, D58, D59, D61]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 4
- Plan: `.scratch/waiter-board/plans/08-a-card-holds-a-plan.md` → Step `plan-lifecycle`
- Originating ticket: `.scratch/waiter-board/wayfinder/08-a-card-holds-a-plan.md`

## What to build

The plan store moves a plan through `draft → pending_approval → approved → closed` and back, or from `draft` to `skipped`. It moves a step through its eight states, refusing every arrow its guard forbids. It also stores the plan's questions, validations and the owner's decisions.

Work goes on from the handed-over revision while a newer revision waits in `draft` (Q12). Covers R4–R7, R12 (INV-018), R14 (INV-020), R15 (INV-021) and R16 (INV-022).

## Implementation map

### Accepted decisions (carry verbatim)

- **D53**: the plan arrows.
  - `open` → `draft`, by the owner or the judge.
  - `save` from `draft`, `pending_approval` or `approved` → `draft`. It keeps `approved_rev` and `handed_over_rev`.
  - `submit`: `draft` → `pending_approval`, by the router. It needs a current revision, no open question, that revision not rejected, and no `not_ready` validation on it unless the owner's `force_submit` is recorded. A missing validation does not block (Mimer).
  - `approve`: `pending_approval` → `approved`, by the owner. Sets `approved_rev = current_rev`.
  - `reject`: `pending_approval` → `draft`, by the owner. Records the revision.
  - `hand_over` on `approved`, by the owner. Sets `handed_over_rev = approved_rev`.
  - `skip`: `draft` → `skipped`, by the owner. Needs a reason; sets `ended_at`.
  - `close` from `draft`, `pending_approval` or `approved`:
    - by the owner, at any time;
    - by the router, when the plan is `approved` and every step of the handed-over revision is `done`.

    Sets `ended_at`.
- **D54**: the Host owner is the one approver, with one approval.
- **D57**: the step arrows, on steps of the handed-over revision.
  - `start`: `pending` → `in_progress`. An agent session takes `session`; every dependency is `done` or `awaiting_merge`.
  - `submit_for_review`: `in_progress` → `ready_for_review`. Needs `pr_url`.
  - `review_start`: `ready_for_review` → `in_review`. `review_session` must differ from `session`.
  - `request_changes`: `in_review` → `changes_requested`. `verdicts` + 1; the third verdict goes to `awaiting_merge` instead.
  - `approve_review` and `comment_review`: `in_review` → `awaiting_merge`. `verdicts` + 1.
  - `feedback`: `awaiting_merge` → `changes_requested`, by the router from a person's PR feedback. Resets `verdicts` to 0.
  - `rework`: `changes_requested` → `in_progress`.
  - `merged`: `awaiting_merge` → `done`, by the router.
  - `fail`: `in_progress` → `failed`.
  - `release`: `in_progress` → `pending`. Agent releases + 1; the third goes to `failed` instead. Owner releases are not counted.
  - `retry`: `failed` → `in_progress`, by the owner. Resets the agent release count.
  - Every write checks and bumps `version`.
- **D58**: questions.
  - A question carries options, a recommendation and an optional assumption.
  - A question with an assumption is stored answered: `answer` = the assumption, `answered_by` = the asker. The owner may confirm or replace it; replacing clears `incorporated_in`.
  - Answers come from the owner, or from the judge on behalf of a member it names (`onBehalfOf`), who is stored as `answered_by`. The router and agents cannot answer.
  - The save that uses an answer marks it incorporated.
- **D59**: one validation per revision and session (`ready` | `not_ready` with concerns). The writing session cannot validate its own revision. Three `not_ready` validations on three consecutive revisions, with no owner decision since, make `decide_escalation` due. The owner's decision (`revise` or `submit`) is a `plan_decision` row.

### Tables (this issue)

```sql
CREATE TABLE IF NOT EXISTS plan_step_run (plan_id TEXT NOT NULL, key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','in_progress','ready_for_review','in_review','changes_requested','awaiting_merge','done','failed')),
  session TEXT, review_session TEXT, pr_url TEXT, notes TEXT, releases INTEGER NOT NULL DEFAULT 0, verdicts INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (plan_id, key));
CREATE TABLE IF NOT EXISTS plan_question (plan_id TEXT NOT NULL, number INTEGER NOT NULL, text TEXT NOT NULL, options TEXT NOT NULL,
  recommended TEXT, assumption TEXT, answer TEXT, answered_by TEXT, answered_at TEXT, incorporated_in INTEGER, PRIMARY KEY (plan_id, number));
CREATE TABLE IF NOT EXISTS plan_validation (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('ready','not_ready')), concerns TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (plan_id, rev, session));
CREATE TABLE IF NOT EXISTS plan_decision (plan_id TEXT NOT NULL, seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('approve','reject','force_submit','hand_over','skip','close','decide_escalation')),
  rev INTEGER, by TEXT NOT NULL, reason TEXT, at TEXT NOT NULL, PRIMARY KEY (plan_id, seq));
```

The `plan_step_run` row for a key is created by the first save that has that key. A save never changes or deletes one (R4, R12).

### Contracts

`PlanStore` gains:

```ts
act(input: { planId: string; action: PlanAction; by: Actor; at: string }): ActOutcome;
stepAct(input: { planId: string; key: string; expectedVersion: number; action: StepAction; by: Actor; at: string }): ActOutcome;
// ActOutcome = { kind: "done"; plan: Plan } | { kind: "refused"; reason: string } | { kind: "stale"; version: number }
```

Files: `lib/{plan-moves.ts,step-moves.ts,questions.ts}` (pure); `tests/{plan-moves,step-moves,questions}.test.ts`; additions to `contract.ts` and `sqlite-plan-store.ts`. If the adapter passes 800 lines, split it by table group.

## Acceptance criteria

- [x] Every plan arrow, with its guard passing and failing.
  - Run: `pnpm vitest run modules/plans`
  - Test: `plan-moves.test.ts`
  - Expected: a row for each D53 arrow, plus these refusals: an open question, a rejected revision, `not_ready` without force (accepted with force), a non-owner actor on owner actions, a save while `pending_approval` and while `approved` (back to `draft`).
  - Expected: `approved_rev = current_rev` holds after every arrow (INV-022).
- [x] Skip.
  - Expected: `skip` by the owner from `draft` with a reason is done. It is refused without a reason, by any other actor, and from `pending_approval` or `approved`.
  - Expected: a new `open` on the card succeeds after `close` and after `skip`.
- [x] Every step arrow follows D57.
  - Test: `step-moves.test.ts`
  - Expected: a self-review is refused (INV-020); the third verdict goes to `awaiting_merge`; PR feedback resets `verdicts`; the third agent release goes to `failed`, and an owner release is not counted.
  - Expected: progress is kept across a save that keeps the key, and is untouched by a save that drops it (INV-018).
  - Expected: steps still move from the handed-over revision while a newer revision is `draft`.
- [x] Questions follow D58.
  - Test: `questions.test.ts`
  - Expected:
    - an assumption counts as answered;
    - owner answers are accepted, and judge-for-member answers are stored with the member;
    - router and agent answers are refused, and answering an answered question is refused;
    - a save incorporates the answer, and replacing an assumption clears `incorporated_in`;
    - a verifier of its own revision is refused (INV-020).
- [x] A stale step write changes nothing (INV-021).
  - Test: `sqlite-plan-store.test.ts`
  - Expected: `stepAct` with a stale `expectedVersion` returns `stale`, and the row is byte-identical.
  - Fails when: the version check is outside the transaction.
- [x] Fresh eyes on real SQLite (INV-020).
  - Expected: a review claim by the implementing session, and a validation by the writing session, are refused after reading the state back through a second connection.
- [x] `pnpm run check` ends `RESULT: PASS`.

## Independent QA

- `verdict: fail` at `589cc8300cdadba2a2ed7042b3c78ae99c58151a`.
- Reproduced a repeated escalation after an owner decision, an implementer's self-approval after another session claims review, step writes after close and skip, a refused zero-step router close, and an agent releasing a step held by another agent.
- Reproduction and persisted SQLite observations: `F:/MyWork/tkitchen/.verification-evidence/issue23/q23-review.md`.
- Repair round 1: all six findings fixed (escalation only after three new consecutive `not_ready` revisions since the last owner decision, verdicts only by the recorded `review_session`, no step moves on `closed`/`skipped` plans, router close of a handed-over zero-step revision, agent submit/fail/release only by the step's holder). The QA reproduction now matches on all 11 observations; `modules/plans` has 52 passing tests and `pnpm check` ends `RESULT: PASS`. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue23/e23-verification.md`.

- Independent re-review: `verdict: fail` at `7c742e3d7d25bee55832c5d27724b7760b165a1c`. All six original reproductions now match. A new boundary probe shows the router can close revision 2 with pending work when only an empty revision 1 was handed over, contrary to the plans model. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue23/q23-rereview.md`.
- Repair round 2: router close now requires `handed_over_rev = approved_rev` (the plans model's `router.close` guard), keeping the legal zero-step close where both are the same revision. Both QA probes now match on every observation; `modules/plans` has 54 passing tests. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue23/e23-verification.md`.

- Independent final re-review: `verdict: pass` at `3532216ad41338728d5c5dd8b374915af37ea99c`. The router refuses an older handover without writing, still closes a current zero-step handover, and closes current nonempty work only after merge. All 21 SQLite observations matched. Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue23/q23-final-review.md`.

## Blocked by

- Local: `22-a-card-holds-a-plan-and-saves-revisions.md`. It provides `PlanStore`, `SqlitePlanStore`, `applySave` and the plan tables. Consumer: `act` and `stepAct` in the same adapter. Proof: the round-trip test of issue 22 still passes.
