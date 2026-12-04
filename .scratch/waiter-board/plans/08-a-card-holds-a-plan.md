# A card holds a plan

Status: cut (2026-12-04) into issues 22–24, slice 4
Source: ticket [`08-a-card-holds-a-plan.md`](../wayfinder/08-a-card-holds-a-plan.md) (plan runner phase 2, `my-home/docs/plan-runner/current-stack-plan.md` 4.2, 4.3, 4.4)
Size: deliveries=1 modules=1 contract=y
Verification profile: model+dst

Map decisions relied on: map: D8 (board per host), map: D13 (one Host owner), map: D31 (the waiter is the card's judge), map: D33 (judge state in `kitchen.db`), map: D49 (plan runner phases 2–5 on this map, tickets 08–11). Evidence: [grounding.md](../grounding.md) "Ticket 08 grounding", GROUND-023..031.

## Summary

A Board card can hold a plan, kept in the host's `kitchen.db`, built on Mimer's patterns: every save stores the whole plan, a stale save is a conflict, step progress follows the step key across revisions, and one pure function, `nextActions(plan)`, names every legal next move and who takes it (a person, the router, or the judge). This slice is a new module, `modules/plans`, proven by tests and a design model; nothing at runtime calls it yet. The router and work rows (ticket 09), the judge's plan moves (ticket 10) and the board screens (ticket 11) build on it.

## Spec

- R1 (Q2): A plan is optional: a card without one is plain chat (a question, a small fix). The Host owner or the judge opens a plan on a Board card when the card needs one; the router and agents cannot. A card has at most one open plan; opening a second while one is open is refused; a closed or skipped plan stays readable and no longer counts as open.
- R2: Saving a revision stores the whole plan (body and ordered steps) with the SHA-256 hash of its canonical JSON. A base revision other than the current one returns `conflict` and changes nothing; the current hash returns `unchanged` and changes nothing; otherwise the revision number rises by one, the plan goes back to `draft`, and the approved revision number is kept.
- R3: A save is refused, naming every error, when a step key does not match `^[a-z0-9]+(-[a-z0-9]+)*$`, two steps share a key, a dependency names no step of the same revision, or the dependencies form a cycle.
- R4: Step progress is keyed by step key: a revision that keeps a key keeps its progress; a revision that drops a key leaves its progress row in place and out of `nextActions`.
- R5 (Q4, Q6): Plan statuses `draft`, `pending_approval`, `approved`, `skipped`, `closed`, with Mimer's arrows and guards (D53). Only the Host owner forces a submit, approves, rejects, hands over, decides an escalation, skips (with a reason) and closes by hand. Work goes on from the handed-over revision while a newer revision waits in `draft` (Q12).
- R6: Step statuses `pending`, `in_progress`, `ready_for_review`, `in_review`, `changes_requested`, `awaiting_merge`, `done`, `failed`, with Mimer's arrows and rules (D57).
- R7 (Q5): Questions: added with options, a recommendation and an optional assumption (an assumption counts as answered until the owner replaces it); answered (D58); marked incorporated by the save that uses them. An open question blocks every planning action.
- R8: `nextActions(plan)` returns the plan's to-do list in Mimer's order, each with `takenBy: "person" | "router" | "judge"` (D60). One predicate, `isLegal(plan, action, actor)`, decides every command; every to-do action is legal for its taker. `checkMoves(plan, moves, taker)` accepts a list only when every move is legal in turn, each checked against the state the earlier moves leave (Q13); otherwise it refuses the whole list with the first reason.
- R9 (Q8): Placeholders for the next tickets: a `plan_work` table with its open-row unique index and no writer (ticket 09), and the read model `PlanStore.view(cardId)` (ticket 11).
- R10 (INV-016): a save on a stale base changes nothing. — harm: a planner's revision silently overwrites one it never saw.
- R11 (INV-017): every action `nextActions` lists is legal for its taker, and the store applies a command exactly when `isLegal` says so. — harm: the router, the judge and the board disagree on what may happen.
- R12 (INV-018): no save changes or deletes a `plan_step_run` row. — harm: finished steps reset after a revision.
- R13 (INV-019): a card never has two plans that are neither `closed` nor `skipped`. — harm: the judge and the router act on different plans of one card.
- R14 (INV-020): no session verifies a revision it wrote or reviews a step it implemented. — harm: fresh eyes are lost.
- R15 (INV-021): a step update with a stale version changes nothing. — harm: two agents both think they hold the step.
- R16 (INV-022): a plan in `approved` has `approved_rev = current_rev`. — harm: work starts from a revision nobody approved.
- R17 (PRG-004): while a plan is approved and handed over, every handed-over step can still reach `done`. — harm: a step of an approved plan gets stuck with no move left.

## Global constraints

- `docs/MODULES.md` Rules: pure `lib/` (only `node:crypto` among Node built-ins), Node code only in `lib/adapters/`, no clock or randomness outside adapters (callers pass `at`; ids come from platform `Ids`), 800 lines per file, entries only.
- `CODING_STANDARDS.md` applies; the glossary lint forbids every `CONTEXT.md` _Avoid_ word in names, among them `event`, `result`, `worker`, `handler`, `message`, `target`, `parent`, `sync`, `channel` (GROUND-028).
- map: D13: one Host owner, no role system. map: D8: plans belong to the host that holds them; nothing moves between hosts.
- Slice 3 (issues 12–21) is still open and owns `modules/triggers/lib/adapters/store.ts` and `modules/judge/`: this slice edits neither (D67).
- Patterns only from Mimer; no Mimer code (plan runner §1).

## Review focus

- `nextActions` and the transitions drifting apart (INV-017): the agreement test in Step `plan-brain` drives every transition from every state in the model and compares.
- Two connections on one `kitchen.db` (D50): a `plans` write must never wait forever or break `KitchenStore`'s upgrade; Step `plan-revisions` opens both in either order on a fresh file and on a v2 file.

## Affected modules

- `modules/plans` (new): contracts, pure core (revisions, transitions, `nextActions`, `checkMoves`), `SqlitePlanStore` adapter on `kitchen.db`.
- Root `index.ts`: exports the plans entry. `docs/MODULES.md`: lists the module. `sim/`: `plans.sim.ts`.

## Questions and assumptions

- Q1 (decided a, 2026-12-04): Where do the plan tables live? — a) in `kitchen.db` through a new `SqlitePlanStore` with its own connection and its own `plan_schema` version row, leaving `KitchenStore` and `user_version` alone b) inside `KitchenStore` on its one connection, as `user_version` 3 c) a separate `plans.db` — recommended: a, because slice 3 is still editing `store.ts` (639 of 800 lines), and nothing in this slice needs a plan write and a judgment in one transaction; ticket 10, which does, must then pick how the two share one (today `KitchenStore`'s connection is private, so that needs a change there) — affects: D50, D64, D67, R10–R16
- Q2 (decided a, 2026-12-04; owner: "a card can have no plan — a pure question or a small bug fix stays chat; whether to open one is decided per card"): How many plans can a card hold, and who opens one? — a) at most one open plan, opened by the Host owner or by the judge (on `@waiter plan this`, ticket 10); a closed plan stays as history, so `replan` closes one and opens the next on the same card b) exactly one plan per card for ever (Mimer's unique work item), every card gets one; replan becomes a new revision c) any number open — recommended: a, because the plan runner's `replan` "closes this plan and opens a new one on the same card" (4.4), one open plan keeps the judge, the router and the board on the same plan, and most cards are chat that needs no plan — affects: R1, R13, D52, D60, D61, Q8
- Q3 (decided a, 2026-12-04): What becomes of the plan runner's `plan.judge_hold` and `judgment` table? — a) keep slice 3's `judge_hold` (one per card) and `judge_session` + `ping_answer` as the judgment record; plans adds neither b) add `plan.judge_hold` and `judgment` as 4.2 drew them, and move the judge onto them in ticket 10 — recommended: a, because slice 3's tables already give one judge per card and each Trigger judged once (GROUND-024), and an open plan is one per card (Q2), so a card hold is a plan hold; b moves data between tables for no new behaviour — affects: D51, out of scope
- Q4 (decided b, 2026-12-04; owner: "if the plan is being created and then the user decides it should be skipped, it should be skipped"): Which plan statuses? — a) `draft`, `pending_approval`, `approved`, `closed`; drop Mimer's `skipped` b) all five, `skipped` with a reason — recommended was a; chosen b, so a plan started and then found unneeded is recorded as skipped with its reason, not just closed. Recorded defaults: only the owner skips, only from `draft` (Mimer §7; no create-with-skip, since a card that needs no plan opens none, Q2); `skipped` is final like `closed` and frees the card for a new plan; Mimer's `Skipped → Closed` arrow is dropped as it changes nothing here — affects: R1, R5, R13, R17, D52, D53, D60
- Q5 (decided a, 2026-12-04): Whose answer counts on a plan question? — a) the Host owner's, typed directly, or any card member's chat answer that the judge records with the member as answerer b) the Host owner's only; a member's chat answer is a comment until the owner confirms — recommended: a, because any member may already ping the waiter (map: D3) and members are the owner's invited collaborators (map: D2); the answerer is stored, so the board can show who decided — affects: R7, D58, D61
- Q6 (assumed a): Who approves? — a) the Host owner alone, one approval b) a minimum-approvals count like Mimer — because map: D13 settles one owner and no roles — affects: R5, D54
- Q7 (assumed a): Who reads plans in this slice? — a) tests and the sim only; nothing wired in `run.ts`; the judge keeps its own `validateMoves` until ticket 10 b) a read-only `tkitchen plan show` — because the ticket says phase 2 is checked by tests only and the CLI is phase 3 (ticket 09) — affects: D62
- Q8 (assumed a): Placeholder shapes — a) `plan_work(id, plan_id, role, step_key, rev, executor, resume_from, brief, requested_by, status, requested_at)` with a unique index on `(plan_id, role, coalesce(step_key, ''), rev)` for `status IN ('requested','starting','running')`, no writer; `PlanStore.view(cardId)` returns `PlanView` (D63) b) leave both to their tickets — because the ticket asks this slice to own both, so 09 and 11 build against a fixed shape — affects: R9, D63
- Q9 (assumed a): Revision format — a) `{ body: string, steps: PlanStepDraft[] }` with `PlanStepDraft = { key, title, repo, dependsOn: string[], substeps: string[] }`, steps in plan order; hash = SHA-256 hex of canonical JSON (keys sorted, steps in order, `dependsOn` as written); `plan.repo` kept from 4.2, nullable b) markdown files per step like Mimer's checkout — because the checkout is the CLI's job (ticket 09) and the store needs one comparable value — affects: R2, D55, D56
- Q10 (assumed a): Escalation — a) three `not_ready` validations on three consecutive revisions, with no owner decision since, give the person action `decide_escalation`; the owner's decision (`revise` or `submit`) is a `plan_decision` row b) no escalation in this slice — because Mimer §16 has it and the phase 2 check covers every action — affects: D59
- Q11 (assumed a): Proof — a) model+dst: `model/plans.mjs` with mutants, and `sim/plans.sim.ts` interleaving two `SqlitePlanStore` connections on one real file with crash points b) table-driven tests only (the phase 2 check) — because the map's profile is model+dst and stale saves and version checks are races — affects: D64
- Q12 (assumed a): Where Mimer's lifecycle bends here — a) keep Mimer's rules: work goes on from the handed-over revision while a newer revision is in `draft`; submit is blocked by an unforced `not_ready` on the current revision, not by a missing validation (the brain puts `verify` first); a step's review verdict count resets when a person's PR feedback sends it back; sub-step progress is the agent's, so `submit_for_review` needs only a `pr_url`; no input threads, so a chat answer reaches `draft` only through the save it causes b) stop all step work whenever a newer draft exists — because Mimer runs this way (`01-mimer-explained.md` §6, §7, §8) and a, unlike b, does not stall approved work on every edit — affects: R5, R6, D53, D57, D60
- Q13 (assumed a): A judge `decide` with several plan moves — a) each move is checked against the state the earlier moves leave, so `answer` then `revise` is legal in one call; all or none apply b) every move checked against the state before the call — because the plan runner's own sequence has the judge "record answer, request planner (revise)" in one decision (3.6) — affects: R8, D60

## Database changes

New tables in `~/.tkitchen/kitchen.db`, created by `SqlitePlanStore` at open, idempotent, versioned by `plan_schema(version INTEGER NOT NULL)` = 1 (D50); `PRAGMA user_version` untouched:

- `plan(id TEXT PK, card_id TEXT NOT NULL, repo TEXT, status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','approved','skipped','closed')), current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER, skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT, CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)))` + `CREATE UNIQUE INDEX plan_one_open_per_card ON plan(card_id) WHERE status NOT IN ('closed','skipped')` (D52)
- `plan_revision(plan_id, number, body, hash, written_by_session, written_by, saved_at, PK (plan_id, number))`
- `plan_step(plan_id, rev, key, position, title, repo, depends_on JSON, substeps JSON, PK (plan_id, rev, key))`
- `plan_step_run(plan_id, key, status CHECK (8 statuses), session, review_session, pr_url, notes, releases INTEGER, verdicts INTEGER, version INTEGER, PK (plan_id, key))`
- `plan_question(plan_id, number, text, options JSON, recommended, assumption, answer, answered_by, answered_at, incorporated_in INTEGER, PK (plan_id, number))`
- `plan_validation(plan_id, rev, verdict CHECK ('ready','not_ready'), concerns JSON, session, at, PK (plan_id, rev, session))`
- `plan_decision(plan_id, seq, kind CHECK ('approve','reject','force_submit','hand_over','skip','close','decide_escalation'), rev, by, reason, at, PK (plan_id, seq))`
- `plan_work(...)` placeholder (Q8).

## Steps

### Step plan-revisions — [tkitchen] A card holds a plan and saves revisions
Walking skeleton: yes
A test opens a plan on a card, saves revision 1, saves again from base 1 (revision 2), saves from stale base 1 (conflict), saves revision 2's content again (unchanged), and reads it back through a fresh connection.

Files: `modules/plans/lib/contract.ts`, `modules/plans/lib/revisions.ts`, `modules/plans/lib/adapters/sqlite-plan-store.ts`, `modules/plans/index.ts`, `modules/plans/adapters.ts`, `modules/plans/tests/revisions.test.ts`, `modules/plans/tests/sqlite-plan-store.test.ts` (all new); `index.ts`, `docs/MODULES.md` (existing)
Delivers: R1, R2, R3, R10, R13
Interfaces: `PlanStore { open(input: { id, cardId, repo, by: Actor, at }): "opened" | "refused"; save(input: { planId, baseRev, draft: PlanDraft, by: Actor, incorporates: number[], at }): SaveOutcome; load(planId): Plan | null; openPlanFor(cardId): Plan | null }`; `SaveOutcome = { kind: "created" | "unchanged"; rev } | { kind: "conflict"; currentRev } | { kind: "invalid"; errors: string[] } | { kind: "refused"; reason }`; pure `planHash(draft): string`, `checkSteps(steps): string[]`, `applySave(plan, input): SaveOutcome & { next?: Plan }`.

- [ ] Write `revisions.test.ts`: table cases for `checkSteps` (bad key, duplicate key, unknown dependency, 2- and 3-step cycle, valid), `planHash` (key order and whitespace in JSON do not change it; step order does), `applySave` (first save on rev 0 with base 0, stale base, same hash, new hash from `approved` keeps `approved_rev` and goes to `draft`, save on `closed` and on `skipped` refused).
- [ ] Run `pnpm vitest run modules/plans`. Expected: fails, module missing.
- [ ] Implement `contract.ts` (`Plan`, `PlanDraft`, `PlanStepDraft` per Q9, `Actor` per D61, `SaveOutcome`), `revisions.ts` (`planHash` with `node:crypto`, `checkSteps`, `applySave`).
- [ ] Write `sqlite-plan-store.test.ts`: open + save round trip through a second connection; second open on a card with an open plan refused (R13); open by router or agent actor refused (R1); conflict leaves every row unchanged (R10); opening `SqlitePlanStore` and `KitchenStore` on one file in either order, on a fresh file, a `user_version` 1 file and a `user_version` 2 file, leaves `user_version` as `KitchenStore` set it (D50); two `SqlitePlanStore` opened one after the other on a fresh file create the tables once.
- [ ] Implement `SqlitePlanStore` (D50: own `DatabaseSync`, WAL, `busy_timeout` 5000; tables created with `CREATE TABLE IF NOT EXISTS` and `plan_schema` written inside one `BEGIN IMMEDIATE`, retried on busy like `KitchenStore.inTx` with its 200-attempt bound, then thrown) with the `plan`, `plan_revision`, `plan_step` DDL; optional `PlanStoreFaults { at(point: "after-begin" \| "before-commit" \| "after-commit"): void }` for the sim (D64); export from `index.ts` / `adapters.ts`; root `index.ts`; add `plans` to `docs/MODULES.md` "Modules today", noting it has no `run.ts` wiring yet (D62).
- [ ] Run `pnpm vitest run modules/plans`. Expected: passes.

### Step plan-lifecycle — [tkitchen] Plan and step transitions with their guards
The store moves a plan through `draft → pending_approval → approved → closed` and back, or from `draft` to `skipped`, and a step through its eight states, refusing every arrow its guard forbids.

Files: `modules/plans/lib/plan-moves.ts`, `modules/plans/lib/step-moves.ts`, `modules/plans/lib/questions.ts` (new); `contract.ts`, `sqlite-plan-store.ts` (from Step plan-revisions); `modules/plans/tests/plan-moves.test.ts`, `step-moves.test.ts`, `questions.test.ts` (new)
Delivers: R4, R5, R6, R7, R12, R14, R15, R16
Interfaces: `PlanStore` gains `act(input: { planId, action: PlanAction, by: Actor, at }): ActOutcome` and `stepAct(input: { planId, key, expectedVersion, action: StepAction, by: Actor, at }): ActOutcome`; `ActOutcome = { kind: "done"; plan: Plan } | { kind: "refused"; reason } | { kind: "stale"; version }`.

- [ ] Write `plan-moves.test.ts`: one row per arrow of D53 with its guard passing and failing (open question, rejected revision, `not_ready` without and with owner force, non-owner actor per Q6, save while `pending_approval` and `approved`), R16 after every arrow; `skip` by the owner with a reason from `draft` succeeds, and is refused without a reason, by any other actor, and from `pending_approval` or `approved`; a second open on the card succeeds after `close` and after `skip` (R13); step actions still listed from the handed-over revision while a newer revision is `draft` (Q12).
- [ ] Write `step-moves.test.ts`: one row per arrow of D57, plus self-review refused (R14), third verdict → `awaiting_merge`, third agent release → `failed` and an owner release not counted, stale `expectedVersion` → `stale` with no change (R15), progress kept across a save that keeps the key and untouched by one that drops it (R4, R12).
- [ ] Write `questions.test.ts`: add, add with an assumption (counts as answered), answer by owner, answer recorded by the judge for a member (Q5), router or agent answer refused, answering an answered question refused, incorporation by save, owner replacing an assumption clears `incorporated_in`; verifier of own revision refused (R14).
- [ ] Write store cases in `sqlite-plan-store.test.ts`: a `stepAct` with a stale version leaves the row byte-identical (R15); a review claim by the implementing session and a validation by the writing session are refused after reading state back through a second connection (R14).
- [ ] Run `pnpm vitest run modules/plans`. Expected: the new files fail.
- [ ] Implement the three pure files and the `plan_step_run`, `plan_question`, `plan_validation`, `plan_decision` DDL and writes in `sqlite-plan-store.ts`; split the adapter by table group if it passes 800 lines.
- [ ] Run `pnpm vitest run modules/plans`. Expected: passes.

### Step plan-brain — [tkitchen] nextActions names every legal move and who takes it
For any plan, `nextActions` lists what may happen next and who does it, `checkMoves` refuses anything else, the board's future read model returns it, and a seeded simulation finds no state where the brain and the transitions disagree.

Files: `modules/plans/lib/next-actions.ts`, `modules/plans/lib/check-moves.ts`, `modules/plans/tests/next-actions.test.ts`, `check-moves.test.ts`, `brain-agreement.test.ts`, `sim/plans.sim.ts`, `sim/runner/plans-runner.ts` (new); `contract.ts`, `sqlite-plan-store.ts` (existing)
Delivers: R8, R9, R11, R17
Interfaces: `nextActions(plan: PlanState): NextAction[]`, `NextAction = { kind: NextActionKind; takenBy: "person" | "router" | "judge"; stepKey?: string; question?: number }`; `isLegal(plan, action: PlanCommand, actor: Actor): { ok: true } | { ok: false; reason }`; `checkMoves(plan, moves: PlanMove[], taker: "router" | "judge"): { ok: true } | { ok: false; reason }`; judge `PlanMove` kinds `plan | revise | replan | instruct | rework | question | answer`, router `PlanMove` kinds `verify | submit | implement | review | merged | close` (D60); `PlanStore.view(cardId): PlanView | null` (D63).

- [ ] Write `next-actions.test.ts`: one table row per D60 rule, in order, with `takenBy`; empty for `closed` and `skipped`; open question hides the planning action; dropped step keys absent.
- [ ] Write `check-moves.test.ts`: every move kind legal and illegal for the judge; a router action sent by the judge refused; one illegal move refuses the whole list.
- [ ] Write `brain-agreement.test.ts` (INV-017): for every plan state in the fixture exported from the design model (`modules/plans/tests/fixtures/model-states.json`), every to-do action is `isLegal` for its taker; every transition command through `act`/`stepAct` is `done` exactly when `isLegal` is ok; every work-request command (`verify`, `implement`, `review`, `plan`, `revise`, `rework`, `instruct`) is accepted by `checkMoves` exactly when `isLegal` is ok.
- [ ] Write the `view` and `plan_work` cases in `sqlite-plan-store.test.ts` (R9): `view` on a card with no plan, an open plan, only closed or skipped plans; a second open `plan_work` row for the same plan, role, step and revision refused; a second row allowed once the first is `ended`.
- [ ] Run `pnpm vitest run modules/plans`. Expected: fails, functions missing.
- [ ] Implement `next-actions.ts`, `check-moves.ts` (`isLegal`, `checkMoves`), `view(cardId)`, and the `plan_work` DDL with its index (Q8).
- [ ] Run `pnpm vitest run modules/plans`. Expected: passes.
- [ ] Write `sim/plans.sim.ts` + `sim/runner/plans-runner.ts`: seed from `DST_SEED` / `DST_SEEDS` like `sim/runner/judge-runner.ts`; two `SqlitePlanStore` connections on one real file per seed; random saves (stale and fresh), plan and step commands; `PlanStoreFaults` throws `CrashError` at `after-begin`, `before-commit`, `after-commit`, and the runner then closes that connection (rolling back an open transaction and freeing its lock) and reopens it; oracles INV-016..022 after every command; at the end, every crash point was hit at least once across the sweep, and from the final state the runner drives legal actions until `closed` or `skipped` (PRG-004).
- [ ] Run `pnpm test:sim sim/plans.sim.ts` with `DST_SEEDS=300` set (PowerShell: `$env:DST_SEEDS=300`). Expected: passes; replay one seed with `DST_SEED=<n>`.
- [ ] Run `pnpm run check`. Expected: last line `RESULT: PASS`.

## Tests

- `plan-revisions` (R2, R10) — unit: canonical hash stability; integration on real SQLite: conflict and unchanged write no row, because the store's transaction is what keeps INV-016.
- `plan-revisions` (D50) — integration: `KitchenStore` and `SqlitePlanStore` on one file, both orders, because the two connections share one file.
- `plan-lifecycle` (R5, R6, R14–R16) — unit tables per arrow on the pure core, plus one store test per guard that reads state back, because the guards live in the core and the version check in SQL.
- `plan-brain` (R8, R11, R17) — unit tables; the agreement test over model-enumerated states.
- `plan-brain` (R9) — integration: `view` on a card with no plan, an open plan, and only closed or skipped plans; `plan_work` index refuses a second open row for the same key.
- Design model: `.scratch/waiter-board/model/plans.mjs` and `plans-mutants.mjs` (bounds: 1 card, 2 revisions, 2 steps with one dependency, 1 question, 2 sessions), composed into `waiter-board.mjs`; written during this ticket's grill (two parts, `planning` and `running`, sequenced like the rest of the map; one model with both passed 400 000 states); 0 violations, 0 deadlocks, every mutant killed, PRG-004 as reachability over `isLegal`. The grill also exports its states to `modules/plans/tests/fixtures/model-states.json` for the agreement test.
- Deterministic seams: `Clock`, `Ids` (platform), seeded PRNG for the sim, `CrashInjector` (`sim/faults/crash.ts`), real SQLite per seed with the file removed after the seed.
- DST fault matrix: stale save racing a fresh save; two `stepAct` with the same version; crash after `BEGIN IMMEDIATE`, before `COMMIT`, after `COMMIT`; `SQLITE_BUSY` from the other connection. Sweep `DST_SEEDS=300 pnpm test:sim sim/plans.sim.ts`; replay `DST_SEED=<n>`.

## Out of scope

- Writing work rows, the router, the dispatcher, the `tk` CLI and a "worker finished" Trigger: [Plans move by themselves](../wayfinder/09-plans-move-by-themselves.md).
- Applying the judge's plan moves inside `decide`, the planner and verifier guides, digest and `chat_search`, starting a plan from `@waiter`: [Agents plan a card](../wayfinder/10-agents-plan-a-card.md). That ticket also decides how a judgment and its plan moves share one transaction (D50).
- Plan, question and approval screens and the "needs you" column: [The board runs a plan](../wayfinder/11-the-board-runs-a-plan.md).
- The Work DAG panel: tickets [06](../wayfinder/06-card-shows-its-work-dag.md) and [07](../wayfinder/07-who-writes-the-work-dag.md).
- `pr_reply`, PR registration from GitHub, merge detection: plan runner phase 6.
- Mimer's `Reverted` step state, person-owned steps (`DoStep`), plan history rows, attachments, digest and run tables.

## Decisions

- D50: `modules/plans` keeps its tables in `kitchen.db` through its own `SqlitePlanStore` connection (WAL, busy 5000, `BEGIN IMMEDIATE` retry), versioned by its own `plan_schema` row; no precedent in the repo versions part of a file (every adapter uses `user_version` for its whole file), so `plan_schema` is new — keeps slice 3's `store.ts` untouched and plans portable behind a port (plan runner 4.1 rule 2). `KitchenStore`'s version-0 path creates only its own table names, so a plans-first open does not break it (verification F-001) — rejected: `KitchenStore` v3, `plans.db` — settled by: choice Q1 — depends on: none
- D51: no `plan.judge_hold`, no `judgment`: slice 3's `judge_hold`, `judge_session`, `ping_answer` stay the judge's hold and record; once-only judging comes from `applyJudgment`'s guarded transaction over `ping_answer` — settled by: choice Q3 — depends on: D52
- D52: at most one plan per card that is neither `closed` nor `skipped` (partial unique index); ended plans stay — settled by: choice Q2 — depends on: none
- D53: plan arrows — `open` → `draft` (owner or judge, Q2); `save` from `draft`, `pending_approval`, `approved` → `draft` (keeps `approved_rev` and `handed_over_rev`); `submit` `draft` → `pending_approval` (router; needs a current revision, no open question, that revision not rejected, and no `not_ready` validation on it unless the owner's `force_submit` is recorded; a missing validation does not block, per Mimer); `approve` `pending_approval` → `approved` (owner; sets `approved_rev = current_rev`); `reject` `pending_approval` → `draft` (owner, records the revision); `hand_over` on `approved` (owner; sets `handed_over_rev = approved_rev`); `skip` `draft` → `skipped` (owner; needs a reason; sets `ended_at`); `close` from `draft`, `pending_approval`, `approved` (owner, any time; sets `ended_at`; router when the plan is `approved` and every step of the handed-over revision is `done`) — precedent: Mimer §7 (GROUND-025), deviations in Q4 and Q12 — settled by: choice Q4 — depends on: Q6, Q12
- D54: one approver, the Host owner, one approval — settled by: map D13 (assumed Q6) — depends on: none
- D55: canonical JSON and SHA-256 hash per Q9; `plan_revision` rows are immutable; a save records `written_by_session` — precedent: Mimer §6 — settled by: choice Q9 — depends on: none
- D56: step definitions per revision in `plan_step`; checks per R3 — precedent: Mimer §8 — settled by: precedent `01-mimer-explained.md` §8 — depends on: D55
- D57: step arrows, on steps of the handed-over revision — `start` `pending` → `in_progress` (agent session takes `session`; dependencies `done` or `awaiting_merge`); `submit_for_review` `in_progress` → `ready_for_review` (needs `pr_url`, Q12); `review_start` `ready_for_review` → `in_review` (agent; `review_session` ≠ `session`); `request_changes` `in_review` → `changes_requested` (`verdicts` + 1; the third verdict goes to `awaiting_merge`); `approve_review` and `comment_review` `in_review` → `awaiting_merge` (`verdicts` + 1); `feedback` `awaiting_merge` → `changes_requested` (router, from a person's PR feedback; resets `verdicts` to 0, Q12); `rework` `changes_requested` → `in_progress`; `merged` `awaiting_merge` → `done` (router); `fail` `in_progress` → `failed`; `release` `in_progress` → `pending` (agent releases + 1; the third goes to `failed`; owner releases not counted); `retry` `failed` → `in_progress` (owner; agent releases reset); every write checks and bumps `version` — precedent: Mimer §8 — settled by: precedent, deviations in Q12 — depends on: D55, Q12
- D58: questions per R7. A question with an assumption is stored answered (`answer` = the assumption, `answered_by` = the asker); the owner may confirm it or replace it, and replacing clears `incorporated_in`. Answering is the owner's, or the judge's on behalf of a member it names, who is stored as `answered_by`; the router and agents cannot answer — settled by: choice Q5 — depends on: none
- D59: validations per revision and session; escalation per Q10 — precedent: Mimer §16 — settled by: choice Q10 — depends on: D55
- D60: `nextActions` is the to-do list, in Mimer's order — `closed` or `skipped` → none; each open question → `answer_question` (person); `pending_approval` → `approve` (person); `draft` with no open question → one planning action by priority: escalated → `decide_escalation` (person), no revision → `plan` (judge), last revision rejected or an answer not incorporated → `revise` (judge), current revision not validated → `verify` (router), validation `not_ready` → `revise` (judge), else → `submit` (router); `approved` and not handed over → `hand_over` (person); whenever a revision is handed over, per step of it in plan order: `pending` with dependencies settled → `implement` (router), `ready_for_review` → `review` (router), `changes_requested` → `rework` (judge), `awaiting_merge` → `merge` (person, on GitHub; the store's `merged` is then the router's), `failed` → `step_failed` (person: `retry` or `close`); `approved` with every step `done` → `close` (router). `isLegal` is the one legality predicate: every to-do action for its taker, plus standing commands the to-do list does not show — owner `reject`, `force_submit`, `skip`, `close`, `release`, `retry`; judge `replan`, `question`, `answer` (with an open question), `instruct` (on a step not `done`); the step arrows of D57 for their actors. Work-request moves (`plan`, `revise`, `rework`, `instruct`, `verify`, `implement`, `review`) are only checked here; writing their work rows is ticket 09/10. `reply` and `escalate` stay the judge module's chat moves (`JudgeMove`), always legal on a live card; `pr_reply` is phase 6. `checkMoves` refuses a router move from the judge and a judge move from the router — precedent: Mimer §15, plan runner 4.3 (GROUND-026) — settled by: precedent — depends on: D53, D57, D58, D59, Q13
- D61: `Actor = { kind: "owner"; id: UserId } | { kind: "judge"; sessionId; onBehalfOf?: UserId } | { kind: "router" } | { kind: "agent"; sessionId }`; owner-only commands (D53, `retry`, `decide_escalation`) refuse every other actor; `open` takes owner or judge (Q2); `answer` takes owner or judge with `onBehalfOf` (Q5); the caller proves ownership — settled by: invisible — depends on: D54, Q2, Q5
- D62: no runtime caller and no `run.ts` wiring in this slice; the judge's `validateMoves` is unchanged — settled by: choice Q7 — depends on: none
- D63: placeholders per Q8; `PlanView = { plan, revision, steps: { def, run }[], questions, validation, actions: NextAction[] }` — placeholder for tickets 09 and 11 — settled by: choice Q8 — depends on: D52, D60
- D64: proof per Q11 — settled by: choice Q11 — depends on: D50
- D65: store methods take `at` from the caller's `Clock`; ids from `Ids` — settled by: code `docs/MODULES.md` → "No clock or randomness outside adapters" — depends on: none
- D66: table names prefixed `plan_` (kitchen.db already has `event`); names avoid glossary words (`SaveOutcome`, `ActOutcome`, actor `agent`) — settled by: code `lint/rules/context-terms.js` (GROUND-028) — depends on: none
- D67: no edit to `modules/triggers` or `modules/judge` — settled by: code `store.ts` (GROUND-023, slice 3 open) — depends on: D50
