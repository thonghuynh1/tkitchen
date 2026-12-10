# Agents plan a card on the waiter board, from @waiter to a submitted plan

Status: draft
Phase: plan-gate
Verify: pending
Source: ticket `wayfinder/10-agents-plan-a-card.md` + owner brief `brief.md` (plan runner phase 4, `my-home/docs/plan-runner/current-stack-plan.md` 4.4, 4.8, 4.9)
Size: deliveries=1 modules=6 contract=y
Verification profile: model+dst

Map decisions relied on: map: D3 (any member may ping, only the owner's bot acts), map: D13 (one Host owner), map: D31 (the waiter is the card's judge), map: D52 (a plan is optional), map: D57–D59 (fresh eyes, three `not_ready` escalate), map: D72–D79 (work rows, dispatcher, `RunLauncher`, loopback `/v1/tk`, `PlanRouter`).

## Summary

The waiter stops being reply-only. The Host owner's `@waiter plan <change>` opens a Plan; a planner agent (on the owner's chosen model) asks questions on the card, revises from chat answers by continuing its stored session, and a fresh verifier checks every revision with blocker or warning findings. A revision with an open blocker never reaches Submit, Approve or Hand over; three blocked checks in a row hand the plan to the owner. Each judge session reads at most 60k tokens of chat, and the dispatcher pauses workers that keep failing. A real run on one card proves it.

## Spec

- R1 (AC1, D88, D94, D97): A Host owner ping asking to build or change something leads to a `reply` plus a `plan` move naming that ping; with no open plan the replay opens one and queues a planner Work request. A `plan` or `replan` move naming a ping whose chat-store author is not the Host owner is refused in `decide`. A member's change request leads to an `escalate` to the Host owner ("<member> asks to open a plan for <change>"). A plain question gets only a `reply`. A committed plan move is replayed only against the plan id stored with it; if that plan has closed meanwhile nothing is written.
- R2 (D86): The judge sorts each ping as `question`, `quick` or `plan` by the tiny test (one-sentence fix, one module, no contract/schema/permission change, no open product question; in doubt `plan`); a `quick` ping runs the plan loop with the owner's Approve.
- R3 (AC2): A planner that needs a decision adds a Plan question with options; the owner's chat answer is recorded by the judge (`answer`) with a `revise`; the planner's `tkitchen work start` lists every question with its answer, and the next revision records the answer as used.
- R4 (AC2, D82, D100): A planner Revise continues the plan's last stored planner session when the stored program equals the worker program, the stored context is under `PLAN_LOOP.resumeCapTokens` (200,000; `TKITCHEN_RESUME_CAP_TOKENS` overrides) and a session was stored; otherwise the planner starts fresh. A model change within the same program still continues.
- R5 (D82, D95): At `tkitchen work finish` the CLI uploads the run's Pi session (gzip) with session id, program, model and last context tokens; an upload over 20 MB gets `413`, the CLI prints a warning and the run still finishes with its own outcome.
- R6 (AC3, D84, D90, D96): `tkitchen step validate` records findings, each `blocker` or `warning` with text, numbered `<rev>.<n>` across the revision; the verdict is `not_ready` exactly when a blocker is open. `tkitchen plan save` names findings as addressed or ignored with a reason. A verifier's `tkitchen work start` lists every earlier finding with its answer. Old `not_ready` validations become one blocker (blank text → "(no text recorded)"), old `ready` validations with text one warning, numbered by `at` then session.
- R7 (AC3, AC4, D83, D92, D98): `submit`, `force_submit`, `approve` and `hand_over` are refused while the revision they act on has an open blocker; warnings never block. After three blocked checks in a row the plan lists `decide_escalation` ("blocker needs you"). When the answering ping's chat-store author is the Host owner, the judge records `decide_escalation` with `reason: "revise"` on the owner's behalf plus `revise`; a member's answer gets an `escalate`; `reason: "submit"` is refused while a blocker is open.
- R8 (AC3, D80): Verifier and reviewer runs are fresh sessions with no judge brief in their prompt and a session id different from the writer's.
- R9 (AC5, D85, D99): A judge prompt holds the last chat summary, the newest entries up to 20,000 tokens and a line naming any skipped seq range; the judge reads more through `chat_read(beforeSeq)` (pages up to 8,000 tokens) and `chat_search(query)`; prompt and tool reads together never exceed 60,000 tokens of chat per session, after which the gate answers "chat budget used up; decide with what you have". An entry over 8,000 tokens is cut with a "truncated, use chat_search" marker. When entries were skipped or the chat after the last summary passes 60,000 tokens, `decide` must carry a `summary`, stored with `upto_seq` = the newest entry in the prompt in the same commit. The "chat too long for the waiter" refusal is removed.
- R10 (D87): Judge tools (`decide`, `chat_read`, `chat_search`) act only on the card and plan of a live Judge grant, rechecked when `decide` commits; no tool takes a card or plan parameter.
- R11 (AC6, D89, D91): A setup failure (login, quota/billing, rate limit, unknown model, missing program), at launch or at exit, pauses all workers on the host after that one run; three failed runs in a row on a card pause the card while other cards keep starting; a clean run resets the count; a run is noted on the card at 30 minutes and its process tree is stopped at 2 hours (a failure); the Host owner's `@waiter retry` becomes an `unpause` move that lifts the pause and resets the count.
- R12 (AC6): Every worker guide carries four hard stops (irreversible or destructive actions, unrequested security-sensitive actions, side effects outside the card's repo or branch, a broken plan design): the worker runs `tkitchen work finish --concern "<why>"` and stops. Guides forbid `gh pr create`, `az boards`, approving and merging.
- R13 (D81): Every worker runs on `TKITCHEN_WORKER_MODEL` (`provider/id[:thinking]`); unset means no `--model`.
- R14 (D80): One real card goes from `@waiter` to question, chat answer, revision 2, fresh verify and Submit on the owner's models, recording tokens and time per judge event and for one Revise continued and one forced fresh.
- R15 (INV-029): A revision with an open blocker is never submitted, forced or not — harm: a plan with a known blocking problem reaches approval and implementation.
- R16 (INV-030): A planner Revise continues a stored session only for the same program and under 200k tokens — harm: a Claude run is fed a Pi session, or a bloated session keeps growing.
- R17 (INV-031): "Blocker needs you" is raised only while the current revision has an open blocker — harm: warnings stall the plan or wake the owner for nothing.
- R18 (INV-032): No worker run starts while its card or the host is paused, and three failed runs in a row pause the card — harm: a broken model or login keeps opening terminals and burning quota.
- R19 (INV-033): Judge tools act only on the card of a live grant — harm: a prompt-injected judge reads or writes another card, or acts after its session ended.
- R20 (INV-034): One judge session never receives more than 60k tokens of chat, prompt and tool reads together — harm: a long card makes every ping slow and expensive whatever the model's window.
- R21 (PRG-006): A revision with an open blocker eventually leads to a clean submit or a "blocker needs you" escalation — harm: planner and verifier ping-pong forever.
- R22 (PRG-007): Every started worker run ends, clean, failed or stopped at the 2-hour limit — harm: a hung worker holds a `MAX_RUNS` slot forever.

## Global constraints

- `docs/MODULES.md` Rules: pure `lib/`, Node only in `lib/adapters/`, no raw clock or randomness outside adapters, 800 lines per file, entries only.
- `CODING_STANDARDS.md`; `local/context-terms` forbids `CONTEXT.md` _Avoid_ words in identifiers (`worker`, `result`, `event`, `handler`, `message`, `target`, `digest`, `cooldown`, `circuit breaker`, `concern` for findings). Use `PlanFinding`, `ChatSummary`, `JudgeGrant`, `JudgeGate`, `WorkPause`, `RoleGuide`, `StoredSession`.
- `modules/judge/lib/router.ts` is 785/800 lines and `modules/triggers/lib/adapters/store.ts` 767/800: each step that changes them first extracts what it changes into a sibling file.
- Each step that changes a schema ships its own complete upgrade: `plan_schema` 3 (findings), 4 (stored sessions), 5 (work pause); `kitchen.db` `user_version` 3 (summary). Existing databases upgrade in place without data loss.
- The chat-store author of a ping, never model text, decides whether a move acts for the Host owner.
- Edges (confirmed): consumers are ticket 11 (reads findings, escalations, pauses, summaries), ticket 16 (starts from `PLAN_LOOP`), ticket 13 (implements the `RunLauncher` report); aiNho, `tkitchen export` and `tkitchen notices` are unaffected. Workload: a handful of cards, 2–5 revisions per plan, `MAX_RUNS = 3`, sessions 0.3–1.5 MB. Setup: this Windows laptop, no Docker or WSL (group policy), `pwsh` + `pi` on PATH, `TKITCHEN_JUDGE_MODEL` + `TKITCHEN_WORKER_MODEL`, judge models with large windows (the 60k budget, not the window, limits reads).

## Review focus

- The real model may ignore the guides (wrong move, a revision that answers no finding, deciding without searching older chat). Only the HITL checkbox in Step `agents-dst-and-real-run` meets a real model; every deviation is recorded in `verification-slice-6.md`.
- Setup-failure detection rests on where Pi records the error; Step `failure-pauses` probes it first, and its test lists one sample line per pattern.

## Affected modules

- `modules/judge`: guides, prompt builder with the 20k push, `decide` schema (`summary`, `unpause`, `decide_escalation`, ping on plan moves), `JudgeGate` with budget, `chat_read` + `chat_search`, plan open and plan-id binding in the outbox, Revise `resumeFrom`, commit and replay extracted from `router.ts`.
- `modules/plans`: findings, verdict from findings, submit/approve/hand-over refusal, `checkMoves` with an actor, stored sessions, work pause, claim filter, `PLAN_LOOP`.
- `modules/dispatcher`: `RunSpec.model`, stored-session file, `RunLauncher` report and `stopRun`, failure rules at launch and exit.
- `modules/board-http`: validate/save/start payloads, binary `work/session` route, `guide` route.
- `modules/cli`: `tkitchen guide`, repeatable flags, session discovery and upload, board wiring.
- `modules/triggers`, `modules/chat`: `judge_summary`, `judge_session` summary columns, `readEntriesBefore`, `searchEntries`.
- `sim/`, `scripts/judge-probe.ts`: fakes, DST, probe.

## Questions and assumptions

- Q1 (answered a): How is the slice proven? — a) real run on the owner's models plus automated tests b) automated only c) pull ticket 11's seams — "A with my own selected model to run" — affects: R14
- Q2 (answered a): How are worker models chosen? — a) one model for all roles b) per role c) per card — "A simple for now" — affects: R13
- Q3 (answered a): Does a planner Revise continue or start fresh? — a) continue a session stored in the database, fresh on another program or ≥ 200k b) always fresh — "if the program is different then it should be default a new program run the our cli" — affects: R4, R5, R16
- Q4 (answered b): Can a blocker be overridden? — a) owner force b) hard block, planner tries first, then the owner — "B seem good" — affects: R7, R15, R17, R21
- Q5 (answered b): How are findings stored? — a) one text b) a list of blocker/warning answered per revision — "B" — affects: R6
- Q6 (answered a): Who writes the chat summary? — a) the judge in its `decide` b) a separate session — "A" — affects: R9
- Q7 (answered c): Who opens a plan? — a) anyone b) explicit "plan" only c) owner directly, member via the owner — "C" — affects: R1
- Q8 (answered b): Where do the quick loop and blueprints go? — a) ticket 10 b) ticket 16; ticket 10 sorts and ships a settings object c) no quick loop — "B" — affects: R2
- Q9 (answered a): How are judge tools permission-checked? — a) in-process gate with a grant b) judge token over loopback HTTP — "A" — affects: R10, R19
- Q10 (answered b): Which failure rules? — a) one rule b) by kind, tstack-style, in the dispatcher for both runners — "A" (place) with the tstack rules confirmed — affects: R11, R18, R22
- Q11 (answered): Edges and migration — "confirm" — affects: R6
- Q12 (answered b): Old plans forced past a blocker — a) leave them b) also refuse approve and hand over while a blocker is open — "1.B" — affects: R7
- Q13 (answered c): How much chat a judge reads — a) window-aware trim b) big model, keep refusing c) 20k in the prompt plus gated reads, 60k per session — "C" — affects: R9, R20
- Q14 (assumed a): Where do role guides live? — a) built into the CLI; workers get theirs by token through `tkitchen guide`, people print any with `tkitchen guide <role>` b) files in the repo — because the CLI and the guides change together (plan runner 4.9) — affects: R12
- Q15 (assumed a): Which guides ship? — a) all five texts, judge/planner/verifier proven by the real run b) three only — because ticket 11 needs implementer and reviewer texts — affects: R12
- Q16 (assumed a): Finding levels — a) two (`blocker`, `warning`) b) three with `note` — because the owner's rule speaks of blockers and warnings only — affects: R6
- Q17 (assumed a): Upload cap — a) 20 MB b) none — because the largest local Pi session is 92 MB and the median 0.3 MB — affects: R5
- Q18 (assumed a): Phase 4's 10-event judge script — a) skipped; tokens per judge event recorded in the real run b) run it — because it adds about ten judge sessions on the owner's quota — affects: R14
- Q19 (assumed a): Tools per role — a) unchanged (`read bash grep find ls`, implementer adds `edit write`) b) give the planner `write` — because the planner saves through `tkitchen plan save` — affects: R12
- Q20 (assumed a): A member's change request — a) the waiter escalates to the owner in chat; the owner's own ping opens the plan b) a plan-level question with Yes/No — because a Plan question needs an open plan and Yes/No buttons arrive with ticket 11 — affects: R1
- Q21 (assumed a): Finding numbers — a) across the revision (`2.1`, `2.2`), whichever verifier wrote them b) per verifier session — because answers name one finding without naming a session — affects: R6
- Q22 (assumed a): Real run's fresh control — a) the same card, second Revise with `TKITCHEN_RESUME_CAP_TOKENS=1` b) a second card on another program — because only the Pi runner ships and a second card has no stored session — affects: R4, R14

## Database changes

`SqlitePlanStore` (`modules/plans/lib/adapters/plan-store-schema.ts` → `PLAN_SCHEMA_VERSION`), each version in one `BEGIN IMMEDIATE` transaction:

- v3: `plan_finding (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, number INTEGER NOT NULL, session TEXT NOT NULL, level TEXT NOT NULL CHECK (level IN ('blocker','warning')), text TEXT NOT NULL, addressed_rev INTEGER, ignored_reason TEXT, PRIMARY KEY (plan_id, rev, number))`; copies old `plan_validation.concerns` per R6; `plan_validation.concerns` stays as a column, no longer read.
- v4: `plan_run` gains `session_id TEXT`, `executor TEXT`, `model TEXT`, `context_tokens INTEGER`; `plan_run_session (run_id TEXT PRIMARY KEY REFERENCES plan_run(id), raw BLOB NOT NULL)`.
- v5: `work_pause (scope TEXT NOT NULL CHECK (scope IN ('host','card')), key TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, lifted_at TEXT, PRIMARY KEY (scope, key, at))`; failures in a row are counted from the card's runs ended after the latest `lifted_at`.

`KitchenStore` `user_version` 2 → 3 (upgrade moved to `modules/triggers/lib/adapters/store-upgrade.ts`, v0, v1 and v2 branches): `judge_session` gains `summary TEXT`, `summary_upto_seq INTEGER`, `plan_id TEXT`; new `judge_summary (card_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, text TEXT NOT NULL, session_key TEXT NOT NULL, at TEXT NOT NULL)`.

## Steps

### Step guides-and-plan-moves — [tkitchen] The waiter opens a plan and agents follow role guides
Walking skeleton: yes
From a card with no plan, the owner's `@waiter plan …` opens a Plan; a planner run starts on the chosen model with its guide, asks a question, the owner answers in chat, the planner saves revision 2 using the answer, a verifier records `ready`, and the router submits, through the real board wiring with a scripted judge and the fake launcher.

Files: `modules/judge/lib/contract.ts`, `modules/judge/lib/guide.md`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/moves.ts`, `modules/judge/lib/plan-moves.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/judge/lib/guides/{planner,verifier,implementer,reviewer}.md` (new), `modules/judge/lib/role-guides.ts` (new), `modules/judge/index.ts`, `modules/plans/lib/workflow-settings.ts` (new), `modules/plans/index.ts`, `modules/board-http/lib/adapters/tk-routes.ts`, `modules/board-http/lib/adapters/tk-work-ops.ts`, `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/run-spec.ts`, `modules/dispatcher/lib/dispatcher.ts`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/cli/lib/parse.ts`, `modules/cli/lib/parse-tk.ts`, `modules/cli/lib/adapters/board-judge.ts`, `modules/cli/lib/adapters/board-plans.ts`, `modules/cli/tests/board-plans-wiring-helpers.ts`
Delivers: R1, R2, R3, R8, R12, R13
Interfaces: `JudgePlans.open(input: PlanOpenInput): "opened" | "refused"`; plan and replan moves carry `to: number` (the ping seq); `roleGuide(role): string`; `RunSpec.model: string | null`; `PLAN_LOOP` (below).

- [ ] Write failing tests: `modules/judge/tests/prompt.test.ts` "each ping line names its author as owner or member", "legal-moves line lists reply, escalate, plan, question, answer, revise, replan, instruct, rework"; `modules/judge/tests/moves.test.ts` "plan naming a member's ping refused", "plan naming the owner's ping accepted", "mixed batch: owner plan + member reply accepted, member plan refused"; `modules/judge/tests/plan-moves-outbox.test.ts` "plan on a card with no plan opens one and queues one planner row; replaying the same session opens nothing more", "replay after the stored plan closed writes nothing"; `modules/judge/tests/role-guides.test.ts` "every worker guide holds the four hard stops and forbids gh pr create, az boards, approve, merge", "verifier and reviewer guides say they get no brief"; `modules/board-http/tests/tk-server.test.ts` "planner work start lists questions with answers"; `modules/dispatcher/tests/run-spec.test.ts` "prompt says run `tkitchen guide`", "model set → `--model <it>`, unset → no flag"; `modules/cli/tests/board-plans-wiring.test.ts` starting with no plan: "owner ping → plan → planner adds question → owner answers in chat → judge answer + revise → planner saves rev 2 naming the answer → verify ready → submit", "member change request → escalate, no plan row", "plain question → reply only".
- [ ] Run `pnpm exec vitest run modules/judge modules/board-http modules/dispatcher modules/cli`. Expected: the new cases fail on the missing plan open, ping binding, guide, author role and `--model`.
- [ ] Add `open` to `JudgePlans` (`contract.ts`), wired to `SqlitePlanStore.open` in `board-judge.ts`; `validatePlanMoves` (`modules/judge/lib/plan-moves.ts`) accepts a `plan` with no open plan; `validateMoves` (`moves.ts`) checks that each `plan`/`replan` names a ping in the batch whose chat-store author is the Host owner; `pi-judge.ts` `planMoveSchema`/`replanMoveSchema` gain `to`.
- [ ] The commit stores the acted-on plan id (`judge_session.plan_id`, added with the v3 kitchen upgrade in Step `judge-summary-and-gate`; until then carried in the moves JSON); `applyWorkFromPlan` (`plan-outbox.ts`) opens the plan keyed by the judge session when none is open, and writes only to the stored plan id.
- [ ] Rewrite `modules/judge/lib/guide.md` for D86/D88/D94 and extend `buildJudgePrompt` with the author role per ping and the full legal-moves line.
- [ ] Add the four worker guides and `roleGuide`; `GET /v1/tk/plans/:planId/guide` (`tk-routes.ts`) returns the guide for the token's role; `startReply` (`tk-work-ops.ts`) adds questions and answers for planner runs; `tkitchen guide` (token role) and `tkitchen guide <role>` (no token, local text) in `parse.ts`/`parse-tk.ts`.
- [ ] Add `PLAN_LOOP` in `modules/plans/lib/workflow-settings.ts` (placeholder for ticket 16): roles with guide and tools, gates `{ questions: true, verify: true, ownerApprove: true }`, `workerModelEnv: "TKITCHEN_WORKER_MODEL"`, `blockedChecks: 3`, `resumeCapTokens: 200_000`, `chatPushTokens: 20_000`, `chatBudgetTokens: 60_000`, `chatPageTokens: 8_000`, `uploadCapBytes: 20_971_520`, `noteAfterMs: 1_800_000`, `stopAfterMs: 7_200_000`, `failuresToPause: 3`; export from `modules/plans/index.ts`.
- [ ] `runPrompt` (`run-spec.ts`) says "Run `tkitchen guide` and do what it says"; `specFor` (called from `Dispatcher.claimAndLaunch`, `dispatcher.ts`) copies `model` from `DispatcherDeps.workerModel`, read from `TKITCHEN_WORKER_MODEL` in `board-plans.ts`; `piScript` adds `--model <model>` when set.
- [ ] Run `pnpm exec vitest run modules/judge modules/board-http modules/dispatcher modules/cli`. Expected: all pass.

### Step findings-and-hard-block — [tkitchen] Verifier findings and the hard block
Verifiers record numbered blocker and warning findings, planners answer them, a blocker stops submit, force submit, approve and hand over, and three blocked checks hand the plan to the owner, whose chat answer restarts the planner.

Files: `modules/plans/lib/contract.ts`, `modules/plans/lib/plan-moves.ts`, `modules/plans/lib/next-actions.ts`, `modules/plans/lib/check-moves.ts`, `modules/plans/lib/check-moves-legality.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-store-rows.ts`, `modules/plans/lib/adapters/plan-store-writes.ts`, `modules/plans/lib/adapters/sqlite-plan-store.ts`, `modules/plans/lib/adapters/plan-findings.ts` (new), `modules/plans/tests/seeded-store.ts`, `modules/plans/tests/fixtures/*`, `modules/router/tests/plan-router-fixture.ts`, `modules/board-http/lib/adapters/tk-step-ops.ts`, `modules/board-http/lib/adapters/tk-plan-ops.ts`, `modules/board-http/lib/adapters/tk-work-ops.ts`, `modules/cli/lib/parse-tk.ts`, `modules/judge/lib/moves.ts`, `modules/judge/lib/plan-moves.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/judge/lib/guides/verifier.md`, `modules/judge/lib/guides/planner.md`, `sim/runner/plans-db-rows.ts`, `sim/runner/plans-drive.ts`, `sim/runner/plans-ops.ts`, `sim/runner/plans-trace-world.ts`, `sim/runner/plans-trace-moves.ts`, `sim/runner/plans-move-e2e-actions.ts`
Delivers: R6, R7, R15, R17, R21
Interfaces: `PlanFinding { rev; number; level: "blocker" | "warning"; text; addressedRev: number | null; ignoredReason: string | null }`; `PlanValidation.findings` replaces `concerns`; validate action `{ kind: "validate"; rev; findings: { level; text }[] }`; save input `answers: ({ rev; number; addressed: true } | { rev; number; ignoredReason: string })[]`; `checkMoves(state, moves, actor: Actor)` replaces the `taker` parameter (callers pass `actorFor(taker)` where they did before).

- [ ] Write failing tests: `modules/plans/tests/plan-findings.test.ts` "warnings only → ready", "one blocker → not_ready", "two blockers and one warning are all stored and both blockers open", "two verifier sessions on rev 2 get 2.1 and 2.2", "save answers 2.1 addressed and 2.2 ignored with reason; 3.1 stays open"; `modules/plans/tests/plan-moves.test.ts` "submit, force_submit, approve and hand_over each refused with an open blocker", "third blocked check lists decide_escalation", "judge decide_escalation revise on behalf of the owner is legal, the same with a member's onBehalfOf refused, reason submit refused while blocked", "decide_escalation then revise in one checkMoves passes on the simulated state"; `modules/plans/tests/sqlite-plan-store-startup.test.ts` "v2 → v3: not_ready with text → blocker, not_ready blank → '(no text recorded)', ready with text → warning, empty → none; two legacy sessions on one revision numbered by at then session; a force-submitted pending plan with a migrated blocker cannot be approved"; `modules/board-http/tests/tk-server.test.ts` "validate with two findings", "save with --addressed and --ignored", "verifier work start lists earlier findings and answers"; `modules/judge/tests/plan-moves-outbox.test.ts` "replay after the escalation decision is written does not write it twice".
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http modules/judge modules/router`. Expected: new cases fail.
- [ ] Implement `plan_finding` and the v3 upgrade; rows and writes in `plan-findings.ts`, `plan-store-rows.ts`, `plan-store-writes.ts`, `sqlite-plan-store.ts`; verdict computed from open blockers; numbers allocated as `max(number) + 1` per revision inside the write.
- [ ] `plan-moves.ts` refuses `submit`, `forceSubmit`, `approve` and `handOver` with an open blocker on the revision they act on; `decide_escalation` (`plan-moves.ts`, `check-moves-legality.ts` `checkEscalation`) accepts a judge actor whose `onBehalfOf` is the Host owner; `checkMoves` takes the actor; the judge's `decide` builds the actor with `onBehalfOf` from the chat-store author of the ping the move answers; `moves.ts`, `modules/judge/lib/plan-moves.ts`, `plan-outbox.ts` and `pi-judge.ts` handle `decide_escalation` (`{ kind, to, reason: "revise" }`).
- [ ] `validatePlan` (`tk-step-ops.ts`), plan save (`tk-plan-ops.ts`), `startReply` for verifier runs (`tk-work-ops.ts`) and repeatable flags in `parse-tk.ts` (`--finding blocker:"…"`, `--finding warning:"…"`, `--addressed 2.1`, `--ignored 2.2:"<reason>"`); verifier guide ceiling rule (an answered warning is not raised as a blocker unless that part changed); planner guide answers every open finding.
- [ ] Update `seeded-store.ts`, plan fixtures, `plan-router-fixture.ts` and the six `sim/runner` files to `findings`.
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http modules/judge modules/router` and `pnpm test:sim`. Expected: all pass.

### Step stored-session-resume — [tkitchen] Revise continues the stored planner session
`tkitchen work finish` uploads the session; a Revise continues it for the same program under the cap, else the planner starts fresh.

Files: `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-work-store.ts`, `modules/plans/lib/adapters/stored-sessions.ts` (new), `modules/board-http/lib/adapters/tk-server.ts`, `modules/board-http/lib/adapters/tk-http.ts`, `modules/board-http/lib/adapters/tk-routes.ts`, `modules/board-http/lib/adapters/tk-session-upload.ts` (new), `modules/cli/lib/parse-tk.ts`, `modules/cli/lib/adapters/tk-client.ts`, `modules/cli/lib/adapters/session-file.ts` (new), `modules/cli/lib/adapters/board-plans.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/resume-choice.ts` (new), `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/dispatcher/lib/adapters/stored-session-file.ts` (new)
Delivers: R4, R5, R16
Interfaces: `chooseResume(last: StoredSessionFacts | null, workerProgram: string, capTokens: number): RunId | null`; `POST /v1/tk/plans/:planId/work/session` — body raw gzip, headers `X-Session-Id`, `X-Executor`, `X-Model`, `X-Context-Tokens`, bound to the authenticated run; `LocalTerminalPiOptions.storedSession: (runId) => Uint8Array | null`; env `TK_SESSION_DIR`, `TK_EXECUTOR` set by the launcher.

- [ ] Write failing tests: `modules/judge/tests/resume-choice.test.ts` "same program under cap → last run", "other program → null", "context 200000 → null", "nothing stored → null", "model differs, same program → last run", "cap 1 → null"; `modules/plans/tests/stored-sessions.test.ts` "stores gzip and facts on the authenticated run", "resume_from on verifier still refused"; `modules/board-http/tests/tk-server.test.ts` "session upload 1.5 MB accepted", "21 MB → 413 and finish still clean", "malformed gzip → 400", "missing X-Executor → 400", "JSON routes keep the 1 MiB cap"; `modules/cli/tests/tk-cli.test.ts` "work finish finds the newest .jsonl in TK_SESSION_DIR, reads id, last model_change and last totalTokens, uploads, then finishes", "no session file → finishes without upload"; `modules/dispatcher/tests/local-terminal-pi.test.ts` "resumeFrom run id → stored session written to <sessionDir>/resume-<runId>.jsonl and `pi --session` names that file", "stored session missing → fresh, no --session".
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/board-http modules/cli modules/dispatcher`. Expected: new cases fail.
- [ ] v4 upgrade and `stored-sessions.ts`; in `tk-server.ts` `respond`, the `work/session` route goes to `tk-session-upload.ts` before `parseBody`, reading the raw body with its own limit (`PLAN_LOOP.uploadCapBytes`) through `tk-http.ts`; every other route keeps `MAX_BODY_BYTES`.
- [ ] `session-file.ts` reads the facts; `tk-client.ts` uploads before `work finish`; the launcher sets `TK_SESSION_DIR` (its `--session-dir`) and `TK_EXECUTOR=pi`.
- [ ] `applyWorkMove` (`plan-outbox.ts`): for `revise` set `resumeFrom` to `chooseResume(...)` over the plan's last finished planner run, cap from `TKITCHEN_RESUME_CAP_TOKENS` or `PLAN_LOOP.resumeCapTokens`; `null` for every other move. The revise brief carries the owner's answer and the findings to change.
- [ ] `resolveLauncher` (`board-plans.ts`) passes `storedSession` from `stored-sessions.ts`; `stored-session-file.ts` writes it before `resumeWords` builds `--session <file>`; none stored → fresh.
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/board-http modules/cli modules/dispatcher`. Expected: all pass.

### Step judge-summary-and-gate — [tkitchen] The judge's 60k chat budget and checked tools
The judge gets the summary and the newest 20k of chat, reads more through budgeted tools on its own card only, and saves a summary in its durable decision.

Files: `modules/judge/lib/contract.ts`, `modules/judge/lib/judge-gate.ts` (new), `modules/judge/lib/chat-window.ts` (new), `modules/judge/lib/judge-commit.ts` (new, extracted from `router.ts`), `modules/judge/lib/router.ts`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/guide.md`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/judge/lib/adapters/judge-summary-store.ts` (new), `modules/triggers/lib/judge-rows.ts`, `modules/triggers/lib/adapters/store.ts`, `modules/triggers/lib/adapters/store-upgrade.ts` (new), `modules/chat/lib/contract.ts`, `modules/chat/lib/adapters/sqlite-store.ts`, `modules/cli/lib/adapters/board-judge.ts`, `scripts/judge-probe.ts`, `modules/judge/tests/router-world.ts`
Delivers: R9, R10, R19, R20
Interfaces: `JudgeGrant { cardId; planId: PlanId | null; sessionKey; expiresAt; budgetTokens; usedTokens }`; `JudgeGate.readChat(grant, beforeSeq)` and `JudgeGate.searchChat(grant, query)` → `JudgeChatEntry[] | { refused: string }`; `JudgeOutcome.summary: string | null`; `JudgeSessionRow.summary`, `.summaryUptoSeq`, `.planId`; `ChatStore.readEntriesBefore(cardId, beforeSeq, limit)`, `ChatStore.searchEntries(cardId, query, limit)`.

- [ ] Write failing tests: `modules/judge/tests/chat-window.test.ts` "300 entries → summary + newest ≤ 20k + 'messages 1–240 not shown'", "one 30k entry → truncated marker", "short chat → everything, no skipped line"; `modules/judge/tests/judge-gate.test.ts` "read and search return only the grant's card", "pages ≤ 8k", "after 60k total the gate refuses with 'chat budget used up'", "expired grant refused", "archived card refused", "decide after expiry refused at commit", "tool schemas have no card field"; `modules/judge/tests/prompt.test.ts` replace the 40k-window refusal case with "a 40k window no longer refuses; the push stays 20k"; `modules/judge/tests/router.test.ts` "skipped entries and decide without summary → refused, judge retried once", "upto_seq is the newest entry in the prompt even if a message arrives during the session"; `modules/judge/tests/plan-moves-outbox.test.ts` "crash after commit: restart replay writes judge_summary from the stored summary and upto_seq, once", "old outbox row without summary replays as before"; `modules/triggers/tests/judge-upgrade.test.ts` "v2 → v3 adds the judge_session columns and judge_summary; reopen is a no-op".
- [ ] Run `pnpm exec vitest run modules/judge modules/chat modules/triggers`. Expected: new cases fail.
- [ ] Move the upgrade into `store-upgrade.ts` with v0, v1 and v2 branches writing `user_version = 3`; add the row fields in `judge-rows.ts`; `judge-summary-store.ts` reads and writes `judge_summary`.
- [ ] Extract prompt building, commit and `replayUnposted` from `router.ts` into `judge-commit.ts`; the commit stores `summary`, `summary_upto_seq` (from the prompt snapshot) and `plan_id` with the moves; live replay and restart replay both write `judge_summary` from the row before marking the session posted.
- [ ] `chat-window.ts` builds the chat part (summary, newest ≤ `PLAN_LOOP.chatPushTokens`, skipped-range line, truncation); `buildJudgePrompt` uses it and drops the "chat too long for the waiter" refusal; the guide tells the judge to search before answering about older decisions.
- [ ] `ChatStore.readEntriesBefore` and `searchEntries`; `JudgeGate` counts tokens (chars ÷ 4) against `PLAN_LOOP.chatBudgetTokens`, checks grant expiry, live session and `ChatService.checkAccess` rules; `pi-judge.ts` registers `chat_read` and `chat_search` beside `decide` and forwards `params.summary`; the grant is minted where a session starts (wired in `board-judge.ts`); update `scripts/judge-probe.ts` and `router-world.ts` doubles.
- [ ] Run `pnpm exec vitest run modules/judge modules/chat modules/triggers`. Expected: all pass.

### Step failure-pauses — [tkitchen] Work pauses and run limits
Setup failures pause the host, repeated failures pause a card, long runs are noted and stopped, and the owner's retry lifts the pause.

Files: `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/dispatcher.ts`, `modules/dispatcher/lib/failure-kinds.ts` (new), `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-work-rows.ts`, `modules/plans/lib/adapters/plan-work-store.ts`, `modules/plans/lib/adapters/work-pause.ts` (new), `modules/judge/lib/moves.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/plans/lib/check-moves-legality.ts`, `modules/dispatcher/tests/fake-launcher.ts`, `modules/cli/tests/board-plans-wiring-helpers.ts`, `sim/doubles/sim-run-launcher.ts`, `sim/plans-move.sim.ts`
Delivers: R11, R18, R22
Interfaces: `RunLauncher.checkRun(handle) → { liveness; exitCode: number | null; errorText: string | null }`; `RunLauncher.stopRun(handle): Promise<void>`; `DispatcherStore.finishRunAndPause(input: FinishRunInput & { pause: { scope; key; reason } | null })`.

- [ ] Probe: run `pi --model nosuch/model -p hi --session-dir <tmp>` and `pi -p hi` with a logged-out provider in a temp dir; record in `grounding.md` where the error appears (exit code, console text, session file line). Expected: one place that holds the error text for both.
- [ ] Write failing tests: `modules/dispatcher/tests/failure-kinds.test.ts` one sample line per pattern (401/not logged in, quota/billing, 429 rate limit, unknown model, `pi` not found) → setup, crash text → other; `modules/dispatcher/tests/dispatcher.test.ts` with the timer scheduler and fake launcher "setup failure at exit pauses host, nothing starts after", "launch rejection 'pi not found' pauses host before the next claim", "three failures on card A pause A, card B still starts", "clean run resets", "30 min → one note", "2 h → stopRun called, counted as failure", "unpause clears pause and count"; `modules/plans/tests/work-runs-dispatch.test.ts` "claim skips paused cards inside the claim transaction", "finishRunAndPause writes both or neither".
- [ ] Run `pnpm exec vitest run modules/dispatcher modules/plans`. Expected: new cases fail.
- [ ] v5 upgrade and `work-pause.ts`; `readNextWork` (`plan-work-rows.ts`) excludes paused cards and returns nothing under a host pause; `finishRunAndPause` in `plan-work-store.ts` in one transaction.
- [ ] Launcher: the `pwsh` script writes `$LASTEXITCODE` to `<sessionDir>/exit-code` after `pi` returns; `errorText` comes from the place the probe found; `stopRun` runs `taskkill /PID <pid> /T /F`. In `Dispatcher.launch` (rejection) and `follow`/`release` (exit), `failure-kinds.ts` classifies and the dispatcher calls `finishRunAndPause` before any further claim; `follow` posts the 30-minute note once and stops runs at 2 hours.
- [ ] `unpause` judge move (`{ kind: "unpause", to }`) in `moves.ts` and `pi-judge.ts`, legal in `check-moves-legality.ts` only when the ping's chat-store author is the Host owner and a pause exists; replay in `plan-outbox.ts` lifts it.
- [ ] Update `fake-launcher.ts`, `board-plans-wiring-helpers.ts`, `sim-run-launcher.ts` and `sim/plans-move.sim.ts` to the new report.
- [ ] Run `pnpm exec vitest run modules/dispatcher modules/plans modules/judge` and `pnpm test:sim`. Expected: all pass.

### Step agents-dst-and-real-run — [tkitchen] Agents DST, model conformance and the real run
Skeleton check: yes
A seeded simulation holds the slice's rules under faults, its traces conform to both design models, and the owner runs one real card to Submit.

Files: `sim/agents-plan.sim.ts` (new), `sim/runner/agents-plan-runner.ts` (new), `sim/runner/agents-trace.ts` (new), `.scratch/waiter-board/verification-slice-6.md` (written by the owner's run)
Delivers: R14, R15, R16, R17, R18, R19, R20, R21, R22

- [ ] Write `sim/agents-plan.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close, temp root removed) with the virtual clock, seeded ids, a scripted `JudgeRunner` and the fake launcher; fault matrix: verifier clean/warning/blocker, three blocked in a row, owner answer, program switch, context ≥ 200k, upload > 20 MB, setup failure at launch and at exit, hang past 2 h, injected other-card read, call after grant expiry, reads past the 60k budget, crash between `decide` commit and replay; oracle checks INV-029..INV-034, PRG-006, PRG-007.
- [ ] `agents-trace.ts` writes `DST_TRACE_OUT_PLAN` (for `agents-plan.mjs`) and `DST_TRACE_OUT_GUARD` (for `agents-guard.mjs`), each starting at its model's `init`. Plan part `projectState`: `status` = `pending_approval` from `plan.status`, `escalated` while `nextActions` lists `decide_escalation` and no owner answer is recorded, else `draft`; `verified`/`blocker`/`warning` from the current revision's validation and findings; `streak` = `not_ready` revisions in a row; `answers` = recorded escalation decisions; `run` = planner run running; `executor`/`storedExec`/`ctxBig` from the worker program and the last stored session; `resumed` = `resumeFrom` set. Guard part: `run`, `starts`, `fails` since the last lift, `cardPaused`/`hostPaused` from `work_pause`, `retries` = unpause moves, `grantLive`, `used` = gate budget in 20k units, `injected` = gate refusals. Actions: each store change emits its model action; a refused move or read emits `forceSubmitRefused`, `readRefused`, `injectedOtherCard` or `callAfterExpiry` with no write; an escalation answer emits `ownerAnswers` then `judgeRevise`.
- [ ] Run `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/agents-plan.sim.ts`. Expected: 0 violations, temp root empty, and each armed floor hit at least once across the sweep (blocked three in a row, program switch, ≥ 200k, setup failure at launch, 2 h stop, budget refusal, other-card read); the sweep fails if a floor is missed.
- [ ] Run `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-plan.mjs --trace <plan-trace>.jsonl --require-actions verifyClean,verifyWarning,verifyBlocker,submit,forceSubmitRefused,judgeRevise,plannerSaveSmall,plannerSaveBig,changeProgram,escalate,ownerAnswers`. Expected: conforms, every action seen.
- [ ] Run `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-guard.mjs --trace <guard-trace>.jsonl --require-actions startRun,finishClean,failOther,deadlineKill,failSetup,ownerRetry,judgeSearch,judgeRead,readRefused,injectedOtherCard,grantExpires,callAfterExpiry`. Expected: conforms, every action seen.
- [ ] Run `pnpm run check`. Expected: `RESULT: PASS`.
- [ ] Done by: Host owner. With `TKITCHEN_JUDGE_MODEL` and `TKITCHEN_WORKER_MODEL` set and `TKITCHEN_HOME` pointing at a fresh folder, run `tkitchen board`, write `@waiter plan <a small change>` on a new card, answer the planner's question in chat and let it reach Submit (continued Revise). Then restart the board with `TKITCHEN_RESUME_CAP_TOKENS=1`, ask on the same card for one more change that needs a question, answer it and let it reach Submit (fresh Revise). Expected: Submit reached twice; each verifier's session id differs from its planner's and its prompt has no brief; tokens and time per judge event and per Revise recorded in `verification-slice-6.md`; issue 21 closed.

## Tests

- `guides-and-plan-moves` (R1, R2, R3, R8, R12, R13) — integration: scripted-judge board wiring from no plan through question, answer, revision 2 and submit; unit: prompt, guides, moves binding, run spec, outbox plan open.
- `findings-and-hard-block` (R6, R7, R15, R17, R21) — unit and store integration on real SQLite; migration on a v2 database; fixtures and sim runners.
- `stored-session-resume` (R4, R5, R16) — unit for `chooseResume`; HTTP, CLI and launcher integration across the upload and resume boundary.
- `judge-summary-and-gate` (R9, R10, R19, R20) — unit for the window, gate and prompt; commit and restart-replay integration; kitchen upgrade.
- `failure-pauses` (R11, R18, R22) — dispatcher unit with the timer scheduler and fake launcher; claim filter and atomic pause on real SQLite.
- `agents-dst-and-real-run` (R14–R22) — DST sweep with armed floors, trace conformance, HITL real run.
- Model: `.scratch/waiter-board/model/agents-plan.mjs` + `agents-plan-mutants.mjs` (398 states, 5/5 killed), `agents-guard.mjs` + `agents-guard-mutants.mjs` (888 states, 6/6 killed), composed in `waiter-board.mjs` (61,945 states, PASS). Eliminated counterexamples: force submit past a blocker; resume across programs or past 200k; warnings escalating; endless revise; starting on a paused card; following an injected card; uncounted tool reads; a hung run never ending.
- DST seams: virtual clock, seeded ids, scripted `JudgeRunner`, fake launcher (launch rejection, exit code, error text, hang), real temp-dir SQLite with strict close and cleanup; sweep `DST_SEEDS=300`; replay one seed with `DST_SEED=<n>`.

## Out of scope

- The quick loop that ships without a person, YAML blueprints (ticket 16).
- Board screens, Approve and Hand over buttons, Yes/No buttons for a member's request, scripted judge and headless launcher for the CLI journey (ticket 11).
- Docker runner (ticket 13); another worker program besides Pi.
- Running implementer and reviewer guides on a real model.
- Per-role or per-card models.

## Decisions

- D80: real run plus automated tests — settled by: choice Q1 — depends on: none
- D81: one `TKITCHEN_WORKER_MODEL` — settled by: choice Q2 — depends on: none
- D82: stored session in `kitchen.db`, resume rules, 20 MB cap — settled by: choice Q3, Q17 — depends on: D81
- D83: hard block, three blocked checks escalate — settled by: choice Q4 — depends on: D84
- D84: findings list with two levels — settled by: choice Q5, Q16 — depends on: none
- D85: judge-written summary — settled by: choice Q6 — depends on: D87, D99
- D86: judge sorts pings; quick → plan loop; `PLAN_LOOP` placeholder for ticket 16 — settled by: choice Q8 — depends on: D88
- D87: `JudgeGrant` + `JudgeGate` in-process — settled by: choice Q9 — depends on: none
- D88: owner opens, member goes through the owner — settled by: choice Q7 — depends on: none
- D89: failure rules in the dispatcher, two runners — settled by: choice Q10 — depends on: none
- D90: migration of old concerns — settled by: choice Q11 — depends on: D84
- D91: `unpause` judge move, owner only — settled by: precedent `modules/plans/lib/check-moves-legality.ts` → `checkEscalation` — depends on: D89
- D92: owner's answer to an escalation becomes `decide_escalation` (revise) on the owner's behalf, author from the chat store — settled by: precedent map D58 — depends on: D83
- D93: guides embedded in the CLI and served by a `guide` route — settled by: choice Q14, Q15, Q19 — depends on: none
- D94: member request → `escalate` to the owner; `plan` with no open plan opens one in the replay — settled by: choice Q20 — depends on: D88
- D95: separate binary session-upload route with its own cap; JSON routes keep 1 MiB — settled by: code `modules/board-http/lib/adapters/tk-http.ts` → `MAX_BODY_BYTES` — depends on: D82
- D96: finding numbers across the revision — settled by: choice Q21 — depends on: D84
- D97: new-plan moves bound to an owner ping and the plan id at commit — settled by: choice Q20 — depends on: D88, D94
- D98: approve and hand over refused with an open blocker — settled by: choice Q12 — depends on: D83
- D99: 20k push, gated reads, 60k per judge session — settled by: choice Q13 — depends on: D87
- D100: real run's fresh control via `TKITCHEN_RESUME_CAP_TOKENS` — settled by: choice Q22 — depends on: D82
