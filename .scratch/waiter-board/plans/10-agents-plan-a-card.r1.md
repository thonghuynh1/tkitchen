# Agents plan a card on the waiter board, from @waiter to a submitted plan

Status: draft
Phase: plan-gate
Verify: pending
Source: ticket `wayfinder/10-agents-plan-a-card.md` + owner brief `brief.md` (plan runner phase 4, `my-home/docs/plan-runner/current-stack-plan.md` 4.4, 4.8, 4.9)
Size: deliveries=1 modules=6 contract=y
Verification profile: model+dst

Map decisions relied on: map: D3 (any member may ping, only the owner's bot acts), map: D13 (one Host owner), map: D31 (the waiter is the card's judge), map: D52 (a plan is optional), map: D57–D59 (fresh eyes, three `not_ready` escalate), map: D72–D79 (work rows, dispatcher, `RunLauncher`, loopback `/v1/tk`, `PlanRouter`).

## Summary

The waiter stops being reply-only. The Host owner's `@waiter plan <change>` opens a Plan; a planner agent (on the owner's chosen model) asks questions on the card, revises from chat answers by continuing its stored session, and a fresh verifier checks every revision with blocker or warning findings. A revision with an open blocker never reaches Submit; three blocked checks in a row hand the plan to the owner. Long chats get a judge-written summary plus `chat_search`, and the dispatcher pauses workers that keep failing. A real run on one card proves it.

## Spec

- R1 (AC1, D88): A Host owner ping asking to build or change something leads to a `plan` move and a planner Work request; a member's change request leads to a `question` move to the Host owner ("Open a plan for …?" Yes/No) and a `plan` move only after the owner's Yes; a plain question gets only a `reply`.
- R2 (D86): The judge sorts each ping as `question`, `quick` or `plan` by the tiny test (one-sentence fix, one module, no contract/schema/permission change, no open product question; in doubt `plan`); a `quick` ping runs the plan loop with the owner's Approve.
- R3 (AC2, D82): A planner Revise after an answer continues the plan's last stored planner session when the stored program equals the worker program, the stored context is under 200,000 tokens and the session was stored; otherwise the planner starts fresh and reads the plan through `tkitchen work start`. A model change within the same program still continues.
- R4 (D82): `tkitchen work finish` uploads the raw session (gzip) with session id, program, model and last context tokens; a session over 20 MB is not stored.
- R5 (AC3, D84): `tkitchen step validate` records a list of findings, each `blocker` or `warning` with text; the verdict is `not_ready` exactly when a blocker is open. `tkitchen plan save` names findings the revision addressed or ignored with a reason. The next verifier sees every earlier finding and its answer.
- R6 (AC3, AC4, D83, D92): `submit` and `force_submit` are refused while the current revision has an open blocker; warnings never block submit or approve. After three blocked checks in a row the plan escalates "blocker needs you"; the Host owner's chat answer becomes `decide_escalation` (`reason: "revise"`) plus `revise`.
- R7 (AC3, D80): Verifier and reviewer runs are fresh sessions with no judge brief in their prompt and a session id different from the writer's.
- R8 (AC5, D85): Past about 60,000 tokens of chat after the last summary, the judge's `decide` carries a `summary`, saved in the same commit; later judges read the summary plus every newer entry, and `chat_search` returns older entries word for word as untrusted data.
- R9 (D87): Judge tools (`decide`, `chat_search`) act only on the card and plan of a live Judge grant; no tool takes a card or plan parameter.
- R10 (AC6, D89, D91): A setup failure (login, quota/billing, rate limit, unknown model, missing program) pauses all workers on the host after that one run; three failed runs in a row on a card pause the card; a clean run resets the count; a run is noted on the card at 30 minutes and killed at 2 hours (a failure); the owner's `@waiter retry` becomes an `unpause` move that lifts the pause.
- R11 (AC6): Every worker guide carries four hard stops (irreversible or destructive actions, unrequested security-sensitive actions, side effects outside the card's repo or branch, a broken plan design): the worker runs `tkitchen work finish --concern "<why>"` and stops. Guides forbid `gh pr create`, `az boards`, approving and merging.
- R12 (D81): Every worker runs on `TKITCHEN_WORKER_MODEL` (`provider/id[:thinking]`); unset means no `--model`.
- R13 (D80): One real card goes from `@waiter` to question, chat answer, revision 2, fresh verify and Submit on the owner's models, recording tokens and time per judge event and for Revise continued vs fresh.
- R14 (INV-029): A revision with an open blocker is never submitted, forced or not — harm: a plan with a known blocking problem reaches approval and implementation.
- R15 (INV-030): A planner Revise continues a stored session only for the same program and under 200k tokens — harm: a Claude run is fed a Pi session, or a bloated session keeps growing.
- R16 (INV-031): "Blocker needs you" is raised only while the current revision has an open blocker — harm: warnings stall the plan or wake the owner for nothing.
- R17 (INV-032): No worker run starts while its card or the host is paused, and three failed runs in a row pause the card — harm: a broken model or login keeps opening terminals and burning quota.
- R18 (INV-033): Judge tools act only on the card of a live grant — harm: a prompt-injected judge reads or writes another card, or acts after its session ended.
- R19 (PRG-006): A revision with an open blocker eventually leads to a clean submit or a "blocker needs you" escalation — harm: planner and verifier ping-pong forever.
- R20 (PRG-007): Every started worker run ends, clean, failed or killed at the 2-hour limit — harm: a hung worker holds a `MAX_RUNS` slot forever.

## Global constraints

- `docs/MODULES.md` Rules: pure `lib/`, Node only in `lib/adapters/`, no raw clock or randomness outside adapters, 800 lines per file, entries only.
- `CODING_STANDARDS.md`; `local/context-terms` forbids `CONTEXT.md` _Avoid_ words in identifiers (`worker`, `result`, `event`, `handler`, `message`, `target`, `digest`, `cooldown`, `circuit breaker`, `concern` as a type name for findings). Use `PlanFinding`, `ChatSummary`, `JudgeGrant`, `JudgeGate`, `WorkPause`, `RoleGuide`, `StoredSession`.
- `modules/judge/lib/router.ts` is 785/800 lines: new judge code goes in sibling files under `modules/judge/lib/`.
- `modules/triggers/lib/adapters/store.ts` is 767/800 lines: the `judge_summary` table goes into `JUDGE_DDL` with the version bump only; its reads and writes live in a new adapter file.
- One Windows host, no Docker or WSL (blocked by group policy); workers stay visible `pwsh` + `pi` windows (map: D72).
- Existing `kitchen.db` upgrades in place without data loss.

## Review focus

- The real model may ignore the guides (wrong move, a revision with no findings answered). The HITL checkbox in Step `failure-pauses-and-real-run` is the only check against a real model; record every deviation in the verification report.
- Error-text matching for setup failures can miss a provider's wording and fall back to the three-in-a-row rule; the dispatcher test lists each pattern with one sample line.

## Affected modules

- `modules/judge`: guide text, prompt (author role, summary, legal plan moves), `decide` schema (`summary`, `unpause`, `decide_escalation`), `JudgeGate` + `chat_search`, Revise `resumeFrom` lookup.
- `modules/plans`: `plan_finding`, verdict computed from findings, submit/force_submit refusal, stored sessions, `work_pause`, migration of old validations.
- `modules/dispatcher`: `RunLauncher` report, output log, `--model`, `--session` from a stored session, failure rules, 30 min note, 2 h kill.
- `modules/board-http`: `/v1/tk` validate/save/finish payloads, `guide` route.
- `modules/cli`: `tkitchen guide <role>`, flags on `step validate`, `plan save`, `work finish`; board wiring of the grant, summary store and pause.
- `modules/triggers`: `judge_summary` table in `JUDGE_DDL`.
- `sim/`: `agents-plan.sim.ts` DST with trace export.

## Questions and assumptions

- Q1 (answered a): How is the slice proven? — a) real run on the owner's models plus automated tests b) automated only c) pull ticket 11's seams — "A with my own selected model to run" — affects: R13
- Q2 (answered a): How are worker models chosen? — a) one model for all roles b) per role c) per card — "A simple for now" — affects: R12
- Q3 (answered a): Does a planner Revise continue or start fresh? — a) continue a session stored in the database, fresh on another program or ≥ 200k b) always fresh — "if the program is different then it should be default a new program run the our cli" — affects: R3, R4, R15
- Q4 (answered b): Can a blocker be overridden? — a) owner force b) hard block, planner tries first, then the owner — "B seem good" — affects: R6, R14, R16, R19
- Q5 (answered b): How are findings stored? — a) one text b) a list of blocker/warning answered per revision — "B" — affects: R5
- Q6 (answered a): Who writes the chat summary? — a) the judge in its `decide` b) a separate session — "A" — affects: R8
- Q7 (answered c): Who opens a plan? — a) anyone, judged from the words b) explicit "plan" only c) owner directly, member via the owner's Yes — "C" — affects: R1
- Q8 (answered b): Where do the quick loop and blueprints go? — a) ticket 10 b) ticket 16, ticket 10 sorts and ships a settings object c) no quick loop — "B" — affects: R2
- Q9 (answered a): How are judge tools permission-checked? — a) in-process gate with a grant fixed at session start b) judge token over loopback HTTP — "A" — affects: R9, R18
- Q10 (answered b): Which failure rules? — a) one rule b) by kind, tstack-style — "A" (rules in the dispatcher, two runners), with the tstack rules confirmed — affects: R10, R17, R20
- Q11 (answered): Edges and migration — "confirm": old `not_ready` concerns become one blocker, `ready` concerns one warning — affects: R5
- Q12 (assumed a): Where do role guides live? — a) built into the CLI, printed by `tkitchen guide <role>` b) files in the repo — because the CLI and the guides change together (plan runner 4.9) — affects: R11
- Q13 (assumed a): Which guides ship? — a) all five texts, judge/planner/verifier proven by the real run b) three only — because ticket 11 needs implementer and reviewer texts to run a plan — affects: R11
- Q14 (assumed a): Finding levels — a) two (`blocker`, `warning`) b) three with `note` — because the owner's rule speaks only of blockers and warnings — affects: R5
- Q15 (assumed a): Upload cap — a) 20 MB b) none — because this machine's largest Pi session is 92 MB and the median 0.3 MB — affects: R4
- Q16 (assumed a): Phase 4's 10-event judge script — a) skipped; tokens per judge event recorded in the real run b) run it — because it adds about ten judge sessions on the owner's quota — affects: R13
- Q17 (assumed a): Tools per role — a) unchanged (`read bash grep find ls`, implementer adds `edit write`) b) give the planner `write` — because the planner saves through `tkitchen plan save` — affects: R11

## Database changes

`SqlitePlanStore` upgrades `plan_schema` 2 → 3 in one `BEGIN IMMEDIATE` transaction (`modules/plans/lib/adapters/plan-store-schema.ts` → `PLAN_SCHEMA_VERSION`):

- `plan_finding (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL, number INTEGER NOT NULL, level TEXT NOT NULL CHECK (level IN ('blocker','warning')), text TEXT NOT NULL, addressed_rev INTEGER, ignored_reason TEXT, PRIMARY KEY (plan_id, rev, session, number))`; migration copies each `plan_validation` row with non-empty `concerns` as finding 1 (`not_ready` → `blocker`, `ready` → `warning`) (D90).
- `plan_run` gains `session_id TEXT`, `executor TEXT`, `model TEXT`, `context_tokens INTEGER`.
- `plan_run_session (run_id TEXT PRIMARY KEY REFERENCES plan_run(id), raw BLOB NOT NULL)` (gzip).
- `work_pause (scope TEXT NOT NULL CHECK (scope IN ('host','card')), key TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (scope, key))`; `plan_run.failures_in_row` is derived from the card's last runs, not stored.

`KitchenStore` bumps `JUDGE_SCHEMA_VERSION` 2 → 3 (`modules/triggers/lib/adapters/store.ts` → `JUDGE_DDL`): `judge_summary (card_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, text TEXT NOT NULL, session_key TEXT NOT NULL, at TEXT NOT NULL)`, written through the `judge_session` outbox replay.

## Steps

### Step guides-and-plan-moves — [tkitchen] The waiter opens a plan and agents follow role guides
Walking skeleton: yes
The owner's `@waiter plan …` opens a Plan, a planner run starts on the chosen model with its role guide, saves revision 1, a verifier records `ready`, and the router submits, all through the real board wiring with a scripted judge and a fake run launcher.

Files: `modules/judge/lib/guide.md`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/guides/*.md` (new), `modules/judge/lib/role-guides.ts` (new), `modules/dispatcher/lib/run-spec.ts`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/cli/lib/parse-tk.ts`, `modules/board-http/lib/adapters/tk-routes.ts`, `modules/cli/lib/adapters/board-plans.ts`
Delivers: R1, R2, R7, R11, R12
Interfaces: `roleGuide(role: "judge" | "planner" | "verifier" | "implementer" | "reviewer"): string`; `RunSpec.model: string | null`.

- [ ] Write failing tests: `modules/judge/tests/prompt.test.ts` cases "prompt names each ping author as owner or member", "legal moves line lists reply, escalate, plan, question, answer, revise, replan, instruct"; `modules/judge/tests/role-guides.test.ts` "every worker guide holds the four hard stops and forbids gh pr create, az boards, approve, merge", "verifier and reviewer guides say no brief"; `modules/dispatcher/tests/run-spec.test.ts` "prompt says run `tkitchen guide <role>`", "model set → `--model <it>`, unset → no flag"; `modules/cli/tests/board-plans-wiring.test.ts` "owner ping → scripted judge plan move → planner run with model → save → verify ready → submit".
- [ ] Run `pnpm exec vitest run modules/judge modules/dispatcher modules/cli`. Expected: the new cases fail on missing moves, guide and `--model`.
- [ ] Rewrite `modules/judge/lib/guide.md` for D86/D88 (sorting by the tiny test, owner vs member, quick → plan loop) and extend `buildJudgePrompt` in `modules/judge/lib/prompt.ts` with the author role per ping and the full legal-moves line.
- [ ] Add `modules/judge/lib/guides/{planner,verifier,implementer,reviewer}.md` and `roleGuide` in `modules/judge/lib/role-guides.ts`; a `GET /v1/tk/plans/:planId/guide` route in `tk-routes.ts` returning the guide for the token's role; `tkitchen guide` in `parse-tk.ts`.
- [ ] Change `runPrompt` in `modules/dispatcher/lib/run-spec.ts` to "Run `tkitchen guide` and do what it says"; add `model` to `RunSpec` from `TKITCHEN_WORKER_MODEL` read in `modules/cli/lib/adapters/board-plans.ts`; `piScript` in `local-terminal-pi.ts` adds `--model <model>` when set.
- [ ] Add the workflow settings object `PLAN_LOOP` (roles with guide and tools, `blockedChecks: 3`, `resumeCapTokens: 200_000`, `summaryAtTokens: 60_000`, `uploadCapBytes: 20 * 1024 * 1024`, `noteAfterMs: 30 min`, `killAfterMs: 2 h`, `failuresToPause: 3`) in `modules/plans/lib/workflow-settings.ts` (placeholder for ticket 16); every later step reads its numbers from it.
- [ ] Run `pnpm exec vitest run modules/judge modules/dispatcher modules/cli`. Expected: all pass.

### Step findings-and-hard-block — [tkitchen] Verifier findings and the hard block
Verifiers record blocker and warning findings, planners answer them, a blocker stops submit and force submit, and three blocked checks hand the plan to the owner.

Files: `modules/plans/lib/contract.ts`, `modules/plans/lib/plan-moves.ts`, `modules/plans/lib/next-actions.ts`, `modules/plans/lib/check-moves-legality.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-findings.ts` (new), `modules/board-http/lib/adapters/tk-step-ops.ts`, `modules/board-http/lib/adapters/tk-plan-ops.ts`, `modules/cli/lib/parse-tk.ts`, `modules/judge/lib/moves.ts`, `modules/judge/lib/guides/verifier.md`
Delivers: R5, R6, R14, R16, R19
Interfaces: `PlanFinding { number; level: "blocker" | "warning"; text; addressedRev: number | null; ignoredReason: string | null }`; `PlanValidation.findings: readonly PlanFinding[]` replaces `concerns`.

- [ ] Write failing tests: `modules/plans/tests/plan-findings.test.ts` "warnings only → ready", "one blocker → not_ready", "two blockers and one warning on one validation are all stored and both blockers listed open", "save addressed 1 ignored 2 records both"; `modules/plans/tests/plan-moves.test.ts` "submit refused with open blocker", "force_submit refused with open blocker", "third blocked check → decide_escalation next action", "judge decide_escalation revise on behalf of owner is legal, submit is refused while blocked"; `modules/plans/tests/plan-store-upgrade.test.ts` "v2 rows migrate: not_ready concerns → blocker, ready concerns → warning, empty → none"; `modules/board-http/tests/tk-server.test.ts` validate with findings and save with `--addressed/--ignored`.
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http`. Expected: new cases fail.
- [ ] Implement `plan_finding` and the v3 upgrade in `plan-store-schema.ts`, reads/writes in `plan-findings.ts`, `PlanValidation.findings` in `contract.ts`, verdict computed in the store.
- [ ] In `plan-moves.ts` refuse `submit` and `forceSubmit` when the current revision has an open blocker; in `check-moves-legality.ts` let the judge record `decide_escalation` with `reason: "revise"` `onBehalfOf` the Host owner (D92) and parse it in `modules/judge/lib/moves.ts`.
- [ ] Extend `validatePlan` in `tk-step-ops.ts` and plan save in `tk-plan-ops.ts` plus `parse-tk.ts` flags (`step validate --finding blocker:"…" --finding warning:"…"`, `plan save --addressed <n> --ignored <n>:"<reason>"`); write the verifier guide's ceiling rule (an answered warning is not raised as a blocker unless that part changed).
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http modules/judge`. Expected: all pass.

### Step stored-session-resume — [tkitchen] Revise continues the stored planner session
`tkitchen work finish` uploads the session; a Revise continues it for the same program under 200k tokens, else starts fresh.

Files: `modules/plans/lib/adapters/plan-work-store.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/stored-sessions.ts` (new), `modules/board-http/lib/adapters/tk-work-ops.ts`, `modules/cli/lib/parse-tk.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/resume-choice.ts` (new), `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/dispatcher/lib/adapters/stored-session-file.ts` (new)
Delivers: R3, R4, R15
Interfaces: `chooseResume(last: StoredSessionFacts | null, workerProgram: string, capTokens: number): RunId | null`.

- [ ] Write failing tests: `modules/judge/tests/resume-choice.test.ts` "same program under cap → last run", "other program → null", "context ≥ 200000 → null", "nothing stored → null", "model differs, same program → last run"; `modules/plans/tests/stored-sessions.test.ts` "finish stores gzip + facts", "21 MB upload not stored, run still finishes clean", "resume_from on verifier refused" (existing rule kept); `modules/dispatcher/tests/local-terminal-pi.test.ts` "resumeFrom → session written to the run's session dir and `pi --session <file>`".
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/dispatcher`. Expected: new cases fail.
- [ ] Add `plan_run` columns and `plan_run_session` (v3) and `stored-sessions.ts`; extend `finishInput` in `tk-work-ops.ts` and `work finish` in `parse-tk.ts` to send the session file's gzip, id, program, model and last context tokens.
- [ ] In `plan-outbox.ts` `applyWorkMove`, for `revise` set `resumeFrom` from `chooseResume` (`resume-choice.ts`); keep `null` for every other move.
- [ ] In the launcher write the stored session to the run's session dir (`stored-session-file.ts`) before `resumeWords` builds `--session`.
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/dispatcher`. Expected: all pass.

### Step judge-summary-and-gate — [tkitchen] Long chats and the judge's checked tools
The judge reads a summary plus newer entries, saves a new summary past 60k tokens, and searches older entries only on its own card.

Files: `modules/judge/lib/judge-gate.ts` (new), `modules/judge/lib/chat-summary.ts` (new), `modules/judge/lib/prompt.ts`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/judge/lib/adapters/judge-summary-store.ts` (new), `modules/triggers/lib/adapters/store.ts`, `modules/chat/lib/contract.ts`, `modules/chat/lib/adapters/sqlite-store.ts`, `modules/cli/lib/adapters/board-judge.ts`
Delivers: R8, R9, R18
Interfaces: `JudgeGrant { cardId; planId: PlanId | null; sessionKey; expiresAt }`; `JudgeGate.searchChat(grant, query): JudgeChatEntry[] | "refused"`; `ChatStore.searchEntries(cardId, query, beforeSeq, limit)`.

- [ ] Write failing tests: `modules/judge/tests/judge-gate.test.ts` "search returns only the grant's card", "expired grant refused", "archived card refused", "tool schema has no card field"; `modules/judge/tests/prompt.test.ts` "summary then entries after it", "past 60k decide without summary is refused and retried once"; `modules/judge/tests/plan-moves-outbox.test.ts` "crash after decide commit replays summary once".
- [ ] Run `pnpm exec vitest run modules/judge modules/chat`. Expected: new cases fail.
- [ ] Bump `JUDGE_SCHEMA_VERSION` to 3 with `judge_summary` in `JUDGE_DDL`; reads/writes in `judge-summary-store.ts`; replay in the existing outbox path.
- [ ] Add `ChatStore.searchEntries`; `JudgeGate` checks grant expiry, session live and `ChatService.checkAccess` rules; register `chat_search` beside `decide` in `pi-judge.ts` (`customTools`, `tools`); add optional `summary` and `unpause` to the `decide` schema.
- [ ] Mint the grant where the router starts a session (wiring in `board-judge.ts`).
- [ ] Run `pnpm exec vitest run modules/judge modules/chat modules/triggers`. Expected: all pass.

### Step failure-pauses-and-real-run — [tkitchen] Work pauses, run limits, DST and the real run
Skeleton check: yes
The dispatcher pauses on setup failures and repeated failures, notes long runs and kills them at 2 hours; the agents DST sweep and the real run close the slice.

Files: `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/dispatcher.ts`, `modules/dispatcher/lib/failure-kinds.ts` (new), `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/plans/lib/adapters/work-pause.ts` (new), `modules/judge/lib/moves.ts`, `modules/plans/lib/check-moves-legality.ts`, `sim/agents-plan.sim.ts` (new), `sim/runner/agents-*.ts` (new)
Delivers: R10, R13, R17, R20, R14, R15, R16, R18, R19
Interfaces: `RunLauncher.checkRun(handle) → { liveness; exitCode: number | null; errorText: string | null }`.

- [ ] Write failing tests: `modules/dispatcher/tests/failure-kinds.test.ts` one sample line per pattern (401/not logged in, quota/billing, rate limit 429, unknown model, `pi` not found) → setup, crash text → other; `modules/dispatcher/tests/dispatcher.test.ts` with `VirtualClock` + `FakeRunLauncher` "setup failure pauses host, no start after", "three failures on card A pause A, card B still starts", "clean run resets", "30 min → one note", "2 h → kill, counted", "unpause clears pause and count".
- [ ] Run `pnpm exec vitest run modules/dispatcher`. Expected: new cases fail.
- [ ] Extend `RunLauncher.checkRun` in `contract.ts`; the terminal launcher tees output to `<sessionDir>/run.log` and reads its tail for `errorText`; `failure-kinds.ts` classifies; `work-pause.ts` stores pauses; the dispatcher's `claimAndLaunch` skips paused card/host and `follow` applies the 30 min note and 2 h kill; `unpause` move in `moves.ts` + `check-moves-legality.ts` (owner only, D91).
- [ ] Write `sim/agents-plan.sim.ts` on real temp-dir SQLite with `VirtualClock`, `SeededIds`, scripted `JudgeRunner` and `FakeRunLauncher` (verifier outcomes, program switch, ≥ 200k context, > 20 MB upload, setup failure, hang past 2 h, injected other-card search, crash between `decide` commit and replay); oracle checks INV-029..INV-033, PRG-006, PRG-007; `DST_TRACE_OUT` exports actions mapped by `projectState` from store rows (validation findings → `blocker`/`warning`, `plan.status`, `plan_run.executor`/`context_tokens`, `work_pause` → `cardPaused`/`hostPaused`, gate refusals → `injected`) to `agents-plan.mjs` and `agents-guard.mjs`.
- [ ] Run `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/agents-plan.sim.ts`. Expected: 0 violations, temp root empty.
- [ ] Run `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-plan.mjs --trace <trace>.jsonl --min-action-coverage 0.9` and the same for `agents-guard.mjs`. Expected: trace conforms; armed floors hit at least once across seeds: `verifyBlocker`, `escalate`, `changeProgram`, `plannerSaveBig`, `failSetup`, `deadlineKill`, `injectedOtherCard`, `callAfterExpiry`.
- [ ] Run `pnpm run check`. Expected: `RESULT: PASS`.
- [ ] Done by: Host owner. With `TKITCHEN_JUDGE_MODEL` and `TKITCHEN_WORKER_MODEL` set, run `tkitchen board`, write `@waiter plan <a small change>` on a real card, answer the planner's question in chat, and let it reach Submit; then run the same Revise once fresh. Expected: Submit reached; verifier session id differs from the planner's and its prompt has no brief; tokens and time per judge event and per Revise recorded in `verification-slice-6.md`; issue 21 closed.

## Tests

- `guides-and-plan-moves` (R1, R2, R7, R11, R12) — integration: scripted-judge board wiring from ping to submit; unit: prompt, guides, run spec.
- `findings-and-hard-block` (R5, R6, R14, R16, R19) — unit + store integration on real SQLite; migration on a v2 fixture database.
- `stored-session-resume` (R3, R4, R15) — unit for `chooseResume`; store and launcher integration.
- `judge-summary-and-gate` (R8, R9, R18) — unit for the gate and prompt; outbox crash integration.
- `failure-pauses-and-real-run` (R10, R13, R17, R20) — dispatcher unit with `VirtualClock`; DST sweep; HITL real run.
- Model: `.scratch/waiter-board/model/agents-plan.mjs` + `agents-plan-mutants.mjs` (398 states, 5/5 killed), `agents-guard.mjs` + `agents-guard-mutants.mjs` (296 states, 5/5 killed), composed in `waiter-board.mjs` (61,353 states, PASS). Eliminated counterexamples: force submit past a blocker; resume across programs or past 200k; warnings escalating; endless revise; starting on a paused card; following an injected card; a hung run never ending.
- DST: seams `VirtualClock`, `SeededIds`, scripted `JudgeRunner`, `FakeRunLauncher`, real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + cleanup); fault matrix as in Step `failure-pauses-and-real-run`; sweep `DST_SEEDS=300`; replay one seed with `DST_SEED=<n>`.

## Out of scope

- The quick loop that ships without a person, YAML blueprints (ticket 16).
- Board screens, Approve and Hand over buttons, scripted judge and headless launcher for the CLI journey (ticket 11).
- Docker runner (ticket 13); this machine cannot run Docker.
- Running implementer and reviewer guides on a real model (ticket 11 onward).
- Per-role or per-card models.

## Decisions

- D80: real run + automated — settled by: choice Q1 — depends on: none
- D81: one `TKITCHEN_WORKER_MODEL` — settled by: choice Q2 — depends on: none
- D82: stored session in `kitchen.db`, resume rules — settled by: choice Q3 — depends on: D81
- D83: hard block, three blocked checks escalate — settled by: choice Q4 — depends on: D84
- D84: findings list — settled by: choice Q5 — depends on: none
- D85: judge-written summary + `chat_search` — settled by: choice Q6 — depends on: D87
- D86: judge sorts pings; quick → plan loop; `PLAN_LOOP` settings object (placeholder for ticket 16) — settled by: choice Q8 — depends on: D88
- D87: `JudgeGrant` + `JudgeGate` in-process — settled by: choice Q9 — depends on: none
- D88: owner opens, member asks the owner — settled by: choice Q7 — depends on: none
- D89: failure rules in the dispatcher, two runners — settled by: choice Q10 — depends on: none
- D90: migration of old concerns — settled by: choice Q11 — depends on: D84
- D91: `unpause` judge move, owner only — settled by: precedent `modules/plans/lib/check-moves-legality.ts` → `checkEscalation` — depends on: D89
- D92: owner's answer to an escalation becomes `decide_escalation` (revise) on the owner's behalf — settled by: precedent map D58 — depends on: D83
- D93: guides embedded in the CLI and served by a `guide` route — settled by: choice Q12 — depends on: none
