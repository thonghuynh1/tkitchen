# Agents plan a card on the waiter board, from @waiter to a submitted plan

Status: grilling
Phase: grilling
Verify: needs-grill
Source: ticket `wayfinder/10-agents-plan-a-card.md` + owner brief `brief.md` (plan runner phase 4, `my-home/docs/plan-runner/current-stack-plan.md` 4.4, 4.8, 4.9)
Size: deliveries=1 modules=6 contract=y
Verification profile: model+dst

Map decisions relied on: map: D3 (any member may ping, only the owner's bot acts), map: D13 (one Host owner), map: D31 (the waiter is the card's judge), map: D52 (a plan is optional), map: D57–D59 (fresh eyes, three `not_ready` escalate), map: D72–D79 (work rows, dispatcher, `RunLauncher`, loopback `/v1/tk`, `PlanRouter`).

## Summary

The waiter stops being reply-only. The Host owner's `@waiter plan <change>` opens a Plan; a planner agent (on the owner's chosen model) asks questions on the card, revises from chat answers by continuing its stored session, and a fresh verifier checks every revision with blocker or warning findings. A revision with an open blocker never reaches Submit; three blocked checks in a row hand the plan to the owner. Long chats get a judge-written summary plus `chat_search`, and the dispatcher pauses workers that keep failing. A real run on one card proves it.

## Spec

- R1 (AC1, D88, D94): A Host owner ping asking to build or change something leads to a `reply` plus a `plan` move; with no open plan the replay opens one and queues a planner Work request. A member's change request leads to an `escalate` move to the Host owner ("<member> asks to open a plan for <change>"); a plan opens only on the owner's own later ping. A plain question gets only a `reply`.
- R2 (D86): The judge sorts each ping as `question`, `quick` or `plan` by the tiny test (one-sentence fix, one module, no contract/schema/permission change, no open product question; in doubt `plan`); a `quick` ping runs the plan loop with the owner's Approve.
- R3 (AC2, D82): A planner Revise continues the plan's last stored planner session when the stored program equals the worker program, the stored context is under 200,000 tokens and a session was stored; otherwise the planner starts fresh and reads the plan through `tkitchen work start`. A model change within the same program still continues.
- R4 (D82): At `tkitchen work finish` the CLI uploads the run's Pi session (gzip) with session id, program, model and last context tokens; an upload over 20 MB is refused with `413`, the CLI prints a warning and the run still finishes with its own outcome.
- R5 (AC3, D84, D90): `tkitchen step validate` records findings, each `blocker` or `warning` with text, numbered within the validation (`<rev>.<n>`); the verdict is `not_ready` exactly when a blocker is open. `tkitchen plan save` names findings by `<rev>.<n>` as addressed or ignored with a reason. A verifier's `tkitchen work start` lists every earlier finding with its answer. Old `not_ready` validations become one blocker (blank text → "(no text recorded)"), old `ready` validations with text one warning; plan statuses stay as they are.
- R6 (AC3, AC4, D83, D92): `submit` and `force_submit` are refused while the current revision has an open blocker; warnings never block submit or approve. After three blocked checks in a row the plan shows "blocker needs you" (`decide_escalation`). When the ping's author, read from the chat store, is the Host owner, the judge records `decide_escalation` with `reason: "revise"` on the owner's behalf plus `revise`; a member's answer gets an `escalate` to the owner; `reason: "submit"` is refused while a blocker is open.
- R7 (AC3, D80): Verifier and reviewer runs are fresh sessions with no judge brief in their prompt and a session id different from the writer's.
- R8 (AC5, D85): Past about 60,000 tokens of chat after the last summary, the judge's `decide` must carry a `summary`; it is saved in the same commit as the moves, covering up to the last entry in that prompt; later judges read the summary plus every newer entry, and `chat_search` returns older entries word for word as untrusted data.
- R9 (D87): Judge tools (`decide`, `chat_search`) act only on the card and plan of a live Judge grant, rechecked when `decide` commits; no tool takes a card or plan parameter.
- R10 (AC6, D89, D91): A setup failure (login, quota/billing, rate limit, unknown model, missing program) pauses all workers on the host after that one run; three failed runs in a row on a card pause the card while other cards keep starting; a clean run resets the count; a run is noted on the card at 30 minutes and its process tree is stopped at 2 hours (a failure); the owner's `@waiter retry` becomes an `unpause` move that lifts the pause and resets the count.
- R11 (AC6): Every worker guide carries four hard stops (irreversible or destructive actions, unrequested security-sensitive actions, side effects outside the card's repo or branch, a broken plan design): the worker runs `tkitchen work finish --concern "<why>"` and stops. Guides forbid `gh pr create`, `az boards`, approving and merging.
- R12 (D81): Every worker runs on `TKITCHEN_WORKER_MODEL` (`provider/id[:thinking]`); unset means no `--model`.
- R13 (D80): One real card goes from `@waiter` to question, chat answer, revision 2, fresh verify and Submit on the owner's models, recording tokens and time per judge event and for one Revise continued and one fresh.
- R14 (INV-029): A revision with an open blocker is never submitted, forced or not — harm: a plan with a known blocking problem reaches approval and implementation.
- R15 (INV-030): A planner Revise continues a stored session only for the same program and under 200k tokens — harm: a Claude run is fed a Pi session, or a bloated session keeps growing.
- R16 (INV-031): "Blocker needs you" is raised only while the current revision has an open blocker — harm: warnings stall the plan or wake the owner for nothing.
- R17 (INV-032): No worker run starts while its card or the host is paused, and three failed runs in a row pause the card — harm: a broken model or login keeps opening terminals and burning quota.
- R18 (INV-033): Judge tools act only on the card of a live grant — harm: a prompt-injected judge reads or writes another card, or acts after its session ended.
- R19 (PRG-006): A revision with an open blocker eventually leads to a clean submit or a "blocker needs you" escalation — harm: planner and verifier ping-pong forever.
- R20 (PRG-007): Every started worker run ends, clean, failed or stopped at the 2-hour limit — harm: a hung worker holds a `MAX_RUNS` slot forever.

## Global constraints

- `docs/MODULES.md` Rules: pure `lib/`, Node only in `lib/adapters/`, no raw clock or randomness outside adapters, 800 lines per file, entries only.
- `CODING_STANDARDS.md`; `local/context-terms` forbids `CONTEXT.md` _Avoid_ words in identifiers (`worker`, `result`, `event`, `handler`, `message`, `target`, `digest`, `cooldown`, `circuit breaker`, `concern` for findings). Use `PlanFinding`, `ChatSummary`, `JudgeGrant`, `JudgeGate`, `WorkPause`, `RoleGuide`, `StoredSession`.
- `modules/judge/lib/router.ts` is 785/800 lines and `modules/triggers/lib/adapters/store.ts` 767/800: new code goes into sibling files; each step that touches them first extracts what it changes.
- Each step that changes a schema ships its own complete upgrade: `plan_schema` 3 (findings), 4 (stored sessions), 5 (work pause); `kitchen.db` `user_version` 3 (summary). Existing `kitchen.db` upgrades in place without data loss.
- Edges (confirmed): consumers are ticket 11 (reads findings, escalations, pauses, summaries), ticket 16 (starts from `PLAN_LOOP`), ticket 13 (implements the `RunLauncher` report); aiNho, `tkitchen export` and `tkitchen notices` are unaffected. Workload: a handful of cards, 2–5 revisions per plan, `MAX_RUNS = 3`, sessions 0.3–1.5 MB. Setup: this Windows laptop, no Docker or WSL (group policy), `pwsh` + `pi` on PATH, `TKITCHEN_JUDGE_MODEL` + `TKITCHEN_WORKER_MODEL`.

## Review focus

- The real model may ignore the guides (wrong move, a revision that answers no finding). Only the HITL checkbox in Step `agents-dst-and-real-run` meets a real model; every deviation is recorded in `verification-slice-6.md`.
- Setup-failure detection rests on where Pi records the error; Step `failure-pauses` probes it first, and its test lists one sample line per pattern.

## Affected modules

- `modules/judge`: guides, prompt, `decide` schema (`summary`, `unpause`, `decide_escalation`), `JudgeGate` + `chat_search`, plan open in the outbox, Revise `resumeFrom`, commit extracted from `router.ts`.
- `modules/plans`: findings, verdict from findings, submit refusal, judge escalation on the owner's behalf, stored sessions, work pause, claim filter.
- `modules/dispatcher`: `RunSpec.model`, stored-session file, `RunLauncher` report and `stopRun`, failure rules.
- `modules/board-http`: validate/save/start/finish payloads, `work/session` upload route, `guide` route.
- `modules/cli`: `tkitchen guide`, repeatable flags, session discovery and upload, board wiring.
- `modules/triggers`, `modules/chat`: `judge_summary`, `searchEntries`.
- `sim/`, `scripts/judge-probe.ts`: fakes, DST, probe.

## Questions and assumptions

- Q1 (answered a): How is the slice proven? — a) real run on the owner's models plus automated tests b) automated only c) pull ticket 11's seams — "A with my own selected model to run" — affects: R13
- Q2 (answered a): How are worker models chosen? — a) one model for all roles b) per role c) per card — "A simple for now" — affects: R12
- Q3 (answered a): Does a planner Revise continue or start fresh? — a) continue a session stored in the database, fresh on another program or ≥ 200k b) always fresh — "if the program is different then it should be default a new program run the our cli" — affects: R3, R4, R15
- Q4 (answered b): Can a blocker be overridden? — a) owner force b) hard block, planner tries first, then the owner — "B seem good" — affects: R6, R14, R16, R19
- Q5 (answered b): How are findings stored? — a) one text b) a list of blocker/warning answered per revision — "B" — affects: R5
- Q6 (answered a): Who writes the chat summary? — a) the judge in its `decide` b) a separate session — "A" — affects: R8
- Q7 (answered c): Who opens a plan? — a) anyone b) explicit "plan" only c) owner directly, member via the owner — "C" — affects: R1
- Q8 (answered b): Where do the quick loop and blueprints go? — a) ticket 10 b) ticket 16; ticket 10 sorts and ships a settings object c) no quick loop — "B" — affects: R2
- Q9 (answered a): How are judge tools permission-checked? — a) in-process gate with a grant b) judge token over loopback HTTP — "A" — affects: R9, R18
- Q10 (answered b): Which failure rules? — a) one rule b) by kind, tstack-style, in the dispatcher for both runners — "A" (place) with the tstack rules confirmed — affects: R10, R17, R20
- Q11 (answered): Edges and migration — "confirm" — affects: R5
- Q12 (assumed a): Where do role guides live? — a) built into the CLI; workers get theirs by token through `tkitchen guide`, people print any with `tkitchen guide <role>` b) files in the repo — because the CLI and the guides change together (plan runner 4.9) — affects: R11
- Q13 (assumed a): Which guides ship? — a) all five texts, judge/planner/verifier proven by the real run b) three only — because ticket 11 needs implementer and reviewer texts — affects: R11
- Q14 (assumed a): Finding levels — a) two (`blocker`, `warning`) b) three with `note` — because the owner's rule speaks of blockers and warnings only — affects: R5
- Q15 (assumed a): Upload cap — a) 20 MB b) none — because the largest local Pi session is 92 MB and the median 0.3 MB — affects: R4
- Q16 (assumed a): Phase 4's 10-event judge script — a) skipped; tokens per judge event recorded in the real run b) run it — because it adds about ten judge sessions on the owner's quota — affects: R13
- Q17 (assumed a): Tools per role — a) unchanged (`read bash grep find ls`, implementer adds `edit write`) b) give the planner `write` — because the planner saves through `tkitchen plan save` — affects: R11
- Q18 (assumed a): A member's change request — a) waiter escalates to the owner in chat; the owner's own ping opens the plan b) a plan-level question with Yes/No — because a Plan question needs an open plan (`validatePlanMoves`) and Yes/No buttons arrive with ticket 11 — affects: R1

## Database changes

`SqlitePlanStore` (`modules/plans/lib/adapters/plan-store-schema.ts` → `PLAN_SCHEMA_VERSION`), each version in one `BEGIN IMMEDIATE` transaction:

- v3: `plan_finding (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL, number INTEGER NOT NULL, level TEXT NOT NULL CHECK (level IN ('blocker','warning')), text TEXT NOT NULL, addressed_rev INTEGER, ignored_reason TEXT, PRIMARY KEY (plan_id, rev, number))`; copies old `plan_validation.concerns` per R5; `plan_validation.concerns` stays as a column, no longer read.
- v4: `plan_run` gains `session_id TEXT`, `executor TEXT`, `model TEXT`, `context_tokens INTEGER`; `plan_run_session (run_id TEXT PRIMARY KEY REFERENCES plan_run(id), raw BLOB NOT NULL)`.
- v5: `work_pause (scope TEXT NOT NULL CHECK (scope IN ('host','card')), key TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, lifted_at TEXT, PRIMARY KEY (scope, key, at))`; failures in a row are counted from the card's runs ended after the latest `lifted_at`.

`KitchenStore` `user_version` 2 → 3 (upgrade moved to `modules/triggers/lib/adapters/store-upgrade.ts`): `ALTER TABLE judge_session ADD COLUMN summary TEXT`; `judge_summary (card_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, text TEXT NOT NULL, session_key TEXT NOT NULL, at TEXT NOT NULL)`.

## Steps

### Step guides-and-plan-moves — [tkitchen] The waiter opens a plan and agents follow role guides
Walking skeleton: yes
From a card with no plan, the owner's `@waiter plan …` opens a Plan, a planner run starts on the chosen model with its role guide, saves revision 1, a verifier records `ready`, and the router submits, through the real board wiring with a scripted judge and the fake launcher.

Files: `modules/judge/lib/guide.md`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/plan-moves.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/guides/{planner,verifier,implementer,reviewer}.md` (new), `modules/judge/lib/role-guides.ts` (new), `modules/judge/index.ts`, `modules/plans/lib/workflow-settings.ts` (new), `modules/plans/index.ts`, `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/run-spec.ts`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/board-http/lib/adapters/tk-routes.ts`, `modules/cli/lib/parse.ts`, `modules/cli/lib/parse-tk.ts`, `modules/cli/lib/adapters/run.ts`, `modules/cli/lib/adapters/board-plans.ts`, `modules/cli/tests/board-plans-wiring-helpers.ts`
Delivers: R1, R2, R7, R11, R12
Interfaces: `roleGuide(role: "judge" | "planner" | "verifier" | "implementer" | "reviewer"): string`; `RunSpec.model: string | null`; `PLAN_LOOP` (below).

- [ ] Write failing tests: `modules/judge/tests/prompt.test.ts` "each ping line names its author as owner or member", "legal-moves line lists reply, escalate, plan, question, answer, revise, replan, instruct, rework"; `modules/judge/tests/plan-moves-outbox.test.ts` "plan move on a card with no plan opens one and queues one planner row; replaying the same session opens nothing more"; `modules/judge/tests/role-guides.test.ts` "every worker guide holds the four hard stops and forbids gh pr create, az boards, approve, merge", "verifier and reviewer guides say they get no brief"; `modules/dispatcher/tests/run-spec.test.ts` "prompt says run `tkitchen guide`", "model set → `--model <it>`, unset → no flag"; `modules/cli/tests/board-plans-wiring.test.ts` starting with no plan: "owner ping → reply + plan → planner run with model → save → verify ready → submit", "member change request → escalate to owner, no plan row", "plain question → reply only".
- [ ] Run `pnpm exec vitest run modules/judge modules/dispatcher modules/cli`. Expected: the new cases fail on the missing plan open, guide, author role and `--model`.
- [ ] `validatePlanMoves` in `modules/judge/lib/plan-moves.ts` accepts a lone `plan` move when the card has no open plan; `applyWorkFromPlan` in `plan-outbox.ts` calls `PlanStore.open` (`PlanOpenInput`, opened by the judge, keyed by the judge session) before queueing the planner row; the one-chat-move-per-ping rule in `moves.ts` stays.
- [ ] Rewrite `modules/judge/lib/guide.md` for D86/D88/D94 and extend `buildJudgePrompt` with the author role per ping (owner when the chat entry's author is the Host owner) and the full legal-moves line.
- [ ] Add the four worker guides and `roleGuide`; `GET /v1/tk/plans/:planId/guide` in `tk-routes.ts` returns the guide for the token's role; `tkitchen guide` (token role) and `tkitchen guide <role>` (no token, local text) in `parse.ts`/`parse-tk.ts`.
- [ ] Add `PLAN_LOOP` in `modules/plans/lib/workflow-settings.ts` (placeholder for ticket 16): roles with guide and tools, gates `{ questions: true, verify: true, ownerApprove: true }`, `workerModelEnv: "TKITCHEN_WORKER_MODEL"`, `blockedChecks: 3`, `resumeCapTokens: 200_000`, `summaryAtTokens: 60_000`, `uploadCapBytes: 20_971_520`, `noteAfterMs: 1_800_000`, `stopAfterMs: 7_200_000`, `failuresToPause: 3`; export from `modules/plans/index.ts`. Later steps read their numbers from it.
- [ ] `runPrompt` in `run-spec.ts` says "Run `tkitchen guide` and do what it says"; `RunSpec.model` comes from `TKITCHEN_WORKER_MODEL` read in `board-plans.ts`; `piScript` adds `--model <model>` when set.
- [ ] Run `pnpm exec vitest run modules/judge modules/dispatcher modules/cli`. Expected: all pass.

### Step findings-and-hard-block — [tkitchen] Verifier findings and the hard block
Verifiers record numbered blocker and warning findings, planners answer them, a blocker stops submit and force submit, and three blocked checks hand the plan to the owner, whose chat answer restarts the planner.

Files: `modules/plans/lib/contract.ts`, `modules/plans/lib/plan-moves.ts`, `modules/plans/lib/next-actions.ts`, `modules/plans/lib/check-moves-legality.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-store-rows.ts`, `modules/plans/lib/adapters/plan-store-writes.ts`, `modules/plans/lib/adapters/sqlite-plan-store.ts`, `modules/plans/lib/adapters/plan-findings.ts` (new), `modules/board-http/lib/adapters/tk-step-ops.ts`, `modules/board-http/lib/adapters/tk-plan-ops.ts`, `modules/board-http/lib/adapters/tk-work-ops.ts`, `modules/cli/lib/parse-tk.ts`, `modules/judge/lib/moves.ts`, `modules/judge/lib/plan-moves.ts`, `modules/judge/lib/guides/verifier.md`, `modules/judge/lib/guides/planner.md`, `sim/runner/plans-db-rows.ts`, `sim/runner/plans-drive.ts`, `sim/runner/plans-ops.ts`, `sim/runner/plans-trace-world.ts`, `sim/runner/plans-trace-moves.ts`, `sim/runner/plans-move-e2e-actions.ts`, `modules/plans/tests/fixtures/*`
Delivers: R5, R6, R14, R16, R19
Interfaces: `PlanFinding { rev; number; level: "blocker" | "warning"; text; addressedRev: number | null; ignoredReason: string | null }`; `PlanValidation.findings: readonly PlanFinding[]` replaces `concerns`; validate action `{ kind: "validate"; rev; findings: { level; text }[] }`; save input `answers: { rev; number; addressed: true } | { rev; number; ignoredReason: string }`.

- [ ] Write failing tests: `modules/plans/tests/plan-findings.test.ts` "warnings only → ready", "one blocker → not_ready", "two blockers and one warning are all stored and both blockers open", "save answers 2.1 addressed and 2.2 ignored with reason; 3.1 stays open"; `modules/plans/tests/plan-moves.test.ts` "submit refused with open blocker", "force_submit refused with open blocker", "third blocked check lists decide_escalation", "judge decide_escalation revise on behalf of the owner is legal when the ping author is the owner, refused for a member, and reason submit refused while blocked"; `modules/plans/tests/sqlite-plan-store-startup.test.ts` "v2 → v3: not_ready with text → blocker, not_ready blank → blocker '(no text recorded)', ready with text → warning, empty → none; a force-submitted plan keeps its status"; `modules/board-http/tests/tk-server.test.ts` "validate with two findings", "save with --addressed and --ignored", "verifier work start lists earlier findings and answers".
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http modules/judge`. Expected: new cases fail.
- [ ] Implement `plan_finding` and the v3 upgrade, rows/writes in `plan-findings.ts`, `plan-store-rows.ts`, `plan-store-writes.ts`, `sqlite-plan-store.ts`; `PlanValidation.findings`; verdict computed from open blockers.
- [ ] `plan-moves.ts` refuses `submit` and `forceSubmit` with an open blocker; `check-moves-legality.ts` `checkEscalation` accepts a judge actor whose `onBehalfOf` is the Host owner for `reason: "revise"`; the judge's `decide` sets `onBehalfOf` from the chat store's author of the ping the move answers (never from model text); `moves.ts` and `modules/judge/lib/plan-moves.ts` parse `decide_escalation`.
- [ ] `validatePlan` (`tk-step-ops.ts`), plan save (`tk-plan-ops.ts`), `startReply` (`tk-work-ops.ts`, verifier role) and repeatable flags in `parse-tk.ts` (`--finding blocker:"…"`, `--finding warning:"…"`, `--addressed 2.1`, `--ignored 2.2:"<reason>"`); verifier guide ceiling rule (an answered warning is not raised as a blocker unless that part changed); planner guide answers every open finding.
- [ ] Update the six `sim/runner` files and plan fixtures to `findings`.
- [ ] Run `pnpm exec vitest run modules/plans modules/board-http modules/judge` and `pnpm test:sim`. Expected: all pass.

### Step stored-session-resume — [tkitchen] Revise continues the stored planner session
`tkitchen work finish` uploads the session; a Revise continues it for the same program under 200k tokens, else the planner starts fresh.

Files: `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-work-store.ts`, `modules/plans/lib/adapters/stored-sessions.ts` (new), `modules/board-http/lib/adapters/tk-http.ts`, `modules/board-http/lib/adapters/tk-routes.ts`, `modules/board-http/lib/adapters/tk-work-ops.ts`, `modules/cli/lib/parse-tk.ts`, `modules/cli/lib/adapters/tk-client.ts`, `modules/cli/lib/adapters/session-file.ts` (new), `modules/judge/lib/plan-outbox.ts`, `modules/judge/lib/resume-choice.ts` (new), `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/dispatcher/lib/adapters/stored-session-file.ts` (new)
Delivers: R3, R4, R15
Interfaces: `chooseResume(last: StoredSessionFacts | null, workerProgram: string, capTokens: number): RunId | null`; `POST /v1/tk/plans/:planId/work/session` (raw gzip body, cap `PLAN_LOOP.uploadCapBytes`, `413` above); env `TK_SESSION_DIR`, `TK_EXECUTOR` set by the launcher.

- [ ] Write failing tests: `modules/judge/tests/resume-choice.test.ts` "same program under cap → last run", "other program → null", "context 200000 → null", "nothing stored → null", "model differs, same program → last run"; `modules/plans/tests/stored-sessions.test.ts` "stores gzip and facts", "resume_from on verifier still refused"; `modules/board-http/tests/tk-server.test.ts` "session upload 1.5 MB accepted", "21 MB → 413 and finish still clean"; `modules/cli/tests/tk-cli.test.ts` "work finish finds the newest .jsonl in TK_SESSION_DIR, reads id, last model_change and last totalTokens, uploads, then finishes"; `modules/dispatcher/tests/local-terminal-pi.test.ts` "resumeFrom run id → stored session written to <sessionDir>/resume-<runId>.jsonl and `pi --session` names that file".
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/board-http modules/cli modules/dispatcher`. Expected: new cases fail.
- [ ] v4 upgrade and `stored-sessions.ts`; the upload route in `tk-routes.ts`/`tk-work-ops.ts` with a route-specific body limit in `tk-http.ts` (the 1 MiB `MAX_BODY_BYTES` stays for every other route).
- [ ] `session-file.ts` in the CLI reads the facts; `tk-client.ts` uploads before `work finish`; the launcher sets `TK_SESSION_DIR` (its `--session-dir`) and `TK_EXECUTOR=pi`.
- [ ] `applyWorkMove` in `plan-outbox.ts`: for `revise` set `resumeFrom` to `chooseResume(...)` over the plan's last finished planner run; `null` for every other move. The judge's revise brief carries the owner's answer and the findings to change.
- [ ] `RunSpec.resumeFrom` holds a run id; `stored-session-file.ts` writes the stored session before `resumeWords` builds `--session <file>`; no stored session → fresh.
- [ ] Run `pnpm exec vitest run modules/judge modules/plans modules/board-http modules/cli modules/dispatcher`. Expected: all pass.

### Step judge-summary-and-gate — [tkitchen] Long chats and the judge's checked tools
The judge reads a summary plus newer entries, saves a new summary in its durable decision past 60k tokens, and searches older entries only on its own card.

Files: `modules/judge/lib/contract.ts`, `modules/judge/lib/judge-gate.ts` (new), `modules/judge/lib/judge-commit.ts` (new, extracted from `router.ts`), `modules/judge/lib/router.ts`, `modules/judge/lib/prompt.ts`, `modules/judge/lib/adapters/pi-judge.ts`, `modules/judge/lib/adapters/judge-summary-store.ts` (new), `modules/triggers/lib/adapters/store.ts`, `modules/triggers/lib/adapters/store-upgrade.ts` (new), `modules/chat/lib/contract.ts`, `modules/chat/lib/adapters/sqlite-store.ts`, `modules/cli/lib/adapters/board-judge.ts`, `scripts/judge-probe.ts`, `modules/judge/tests/router-world.ts`
Delivers: R8, R9, R18
Interfaces: `JudgeGrant { cardId; planId: PlanId | null; sessionKey; expiresAt }`; `JudgeGate.searchChat(grant, query) → JudgeChatEntry[] | "refused"`; `JudgeOutcome.summary: string | null`; `ChatStore.searchEntries(cardId, query, beforeSeq, limit)`.

- [ ] Write failing tests: `modules/judge/tests/judge-gate.test.ts` "search returns only the grant's card", "expired grant refused", "archived card refused", "decide after expiry refused at commit", "tool schemas have no card field"; `modules/judge/tests/prompt.test.ts` "summary first, then entries after upto_seq"; `modules/judge/tests/router.test.ts` "past 60k a decide without summary is refused and the judge retries once", "upto_seq is the last entry in the prompt, not a model value"; `modules/judge/tests/plan-moves-outbox.test.ts` "crash after commit replays the summary once", "old outbox row without summary replays as before"; `modules/triggers/tests/store-upgrade.test.ts` "v2 → v3 adds summary column and judge_summary, reopen is a no-op".
- [ ] Run `pnpm exec vitest run modules/judge modules/chat modules/triggers`. Expected: new cases fail.
- [ ] Move the upgrade into `store-upgrade.ts` with explicit v0, v1, v2 branches writing `user_version = 3`; `judge-summary-store.ts` reads and writes `judge_summary`.
- [ ] Extract prompt building and the commit from `router.ts` into `judge-commit.ts`; the commit stores `summary` on `judge_session` with the moves; outbox replay writes `judge_summary` with `upto_seq` from the prompt snapshot.
- [ ] `ChatStore.searchEntries`; `JudgeGate` checks grant expiry, live session and `ChatService.checkAccess` rules; `pi-judge.ts` registers `chat_search` beside `decide` and forwards `params.summary`; mint the grant where a session starts (wired in `board-judge.ts`); update `scripts/judge-probe.ts` and `router-world.ts` doubles.
- [ ] Run `pnpm exec vitest run modules/judge modules/chat modules/triggers`. Expected: all pass.

### Step failure-pauses — [tkitchen] Work pauses and run limits
Setup failures pause the host, repeated failures pause a card, long runs are noted and stopped, and the owner's retry lifts the pause.

Files: `modules/dispatcher/lib/contract.ts`, `modules/dispatcher/lib/dispatcher.ts`, `modules/dispatcher/lib/failure-kinds.ts` (new), `modules/dispatcher/lib/adapters/local-terminal-pi.ts`, `modules/plans/lib/adapters/plan-store-schema.ts`, `modules/plans/lib/adapters/plan-work-rows.ts`, `modules/plans/lib/adapters/work-pause.ts` (new), `modules/judge/lib/moves.ts`, `modules/judge/lib/plan-outbox.ts`, `modules/plans/lib/check-moves-legality.ts`, `modules/dispatcher/tests/fake-launcher.ts`, `modules/cli/tests/board-plans-wiring-helpers.ts`, `sim/doubles/sim-run-launcher.ts`, `sim/plans-move.sim.ts`
Delivers: R10, R17, R20
Interfaces: `RunLauncher.checkRun(handle) → { liveness; exitCode: number | null; errorText: string | null }`; `RunLauncher.stopRun(handle): Promise<void>`.

- [ ] Probe: run `pi --model nosuch/model -p hi --session-dir <tmp>` and `pi -p hi` with a logged-out provider in a temp dir; record in `grounding.md` where the error appears (exit code, console text, session file line). Expected: one place that holds the error text for both.
- [ ] Write failing tests: `modules/dispatcher/tests/failure-kinds.test.ts` one sample line per pattern (401/not logged in, quota/billing, 429 rate limit, unknown model, `pi` not found) → setup, crash text → other; `modules/dispatcher/tests/dispatcher.test.ts` with the timer scheduler and fake launcher "setup failure pauses host, nothing starts after", "three failures on card A pause A, card B still starts", "clean run resets", "30 min → one note", "2 h → stopRun called, counted as failure", "unpause clears pause and count"; `modules/plans/tests/work-runs-dispatch.test.ts` "claim skips paused cards inside the claim transaction".
- [ ] Run `pnpm exec vitest run modules/dispatcher modules/plans`. Expected: new cases fail.
- [ ] v5 upgrade and `work-pause.ts`; `readNextWork` in `plan-work-rows.ts` excludes paused cards and returns nothing under a host pause.
- [ ] Launcher: the `pwsh` script writes `$LASTEXITCODE` to `<sessionDir>/exit-code` after `pi` returns; `errorText` is read from the place the probe found; `stopRun` runs `taskkill /PID <pid> /T /F`. `failure-kinds.ts` classifies; the dispatcher records pauses, posts the 30-minute note once, stops runs at 2 hours.
- [ ] `unpause` judge move in `moves.ts`, legal in `check-moves-legality.ts` only for the Host owner's ping (author from the chat store) while a pause exists; replay in `plan-outbox.ts` lifts it.
- [ ] Update the three launcher fakes and `sim/plans-move.sim.ts` to the new report.
- [ ] Run `pnpm exec vitest run modules/dispatcher modules/plans modules/judge` and `pnpm test:sim`. Expected: all pass.

### Step agents-dst-and-real-run — [tkitchen] Agents DST, model conformance and the real run
Skeleton check: yes
A seeded simulation holds the slice's rules under faults, its traces conform to both design models, and the owner runs one real card to Submit.

Files: `sim/agents-plan.sim.ts` (new), `sim/runner/agents-plan-runner.ts` (new), `sim/runner/agents-trace.ts` (new), `.scratch/waiter-board/verification-slice-6.md` (written by the owner's run)
Delivers: R13, R14, R15, R16, R17, R18, R19, R20

- [ ] Write `sim/agents-plan.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close, temp root removed) with the virtual clock, seeded ids, a scripted `JudgeRunner` and the fake launcher; fault matrix: verifier clean/warning/blocker, three blocked in a row, owner answer, program switch, context ≥ 200k, upload > 20 MB, setup failure, hang past 2 h, injected other-card search, call after grant expiry, crash between `decide` commit and replay; oracle checks INV-029..INV-033, PRG-006, PRG-007.
- [ ] `agents-trace.ts` writes two traces, `DST_TRACE_OUT_PLAN` for `agents-plan.mjs` and `DST_TRACE_OUT_GUARD` for `agents-guard.mjs`, each starting at its model's `init` and mapping store rows by `projectState`: plan part — `plan.status`, current revision and its validation (`verified`, open blocker → `blocker`, warnings → `warning`), blocked checks in a row → `streak`, escalation answers → `answers`, running planner → `run`, worker program and the last stored session's executor and `context_tokens ≥ 200000` → `executor`/`storedExec`/`ctxBig`, resume chosen → `resumed`; guard part — running run → `run`, starts, failures since the last lift → `fails`, `work_pause` rows → `cardPaused`/`hostPaused`, retries, grant live, gate refusals → `injected`. Each store change emits the matching model action name.
- [ ] Run `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/agents-plan.sim.ts`. Expected: 0 violations, temp root empty.
- [ ] Run `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-plan.mjs --trace <plan-trace>.jsonl --require-actions verifyClean,verifyWarning,verifyBlocker,submit,forceSubmitRefused,judgeRevise,plannerSaveSmall,plannerSaveBig,changeProgram,escalate,ownerAnswers`. Expected: conforms, every action seen.
- [ ] Run `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/agents-guard.mjs --trace <guard-trace>.jsonl --require-actions startRun,finishClean,failOther,deadlineKill,failSetup,ownerRetry,judgeSearch,injectedOtherCard,grantExpires,callAfterExpiry`. Expected: conforms, every action seen.
- [ ] Run `pnpm run check`. Expected: `RESULT: PASS`.
- [ ] Done by: Host owner. With `TKITCHEN_JUDGE_MODEL` and `TKITCHEN_WORKER_MODEL` set and `TKITCHEN_HOME` pointing at a fresh folder, run `tkitchen board`, write `@waiter plan <a small change>` on a new card, answer the planner's question in chat and let it reach Submit (continued Revise). Then repeat on a second new card with the same request and answer, with `TKITCHEN_WORKER_MODEL` pointing at another program's model (fresh Revise). Expected: Submit reached on both; each verifier's session id differs from its planner's and its prompt has no brief; tokens and time per judge event and per Revise recorded in `verification-slice-6.md`; issue 21 closed.

## Tests

- `guides-and-plan-moves` (R1, R2, R7, R11, R12) — integration: scripted-judge board wiring from no plan to submit; unit: prompt, guides, run spec, outbox plan open.
- `findings-and-hard-block` (R5, R6, R14, R16, R19) — unit and store integration on real SQLite; migration on a v2 database; sim fixtures.
- `stored-session-resume` (R3, R4, R15) — unit for `chooseResume`; HTTP, CLI and launcher integration across the upload and resume boundary.
- `judge-summary-and-gate` (R8, R9, R18) — unit for the gate and prompt; commit and outbox crash integration; store upgrade.
- `failure-pauses` (R10, R17, R20) — dispatcher unit with the timer scheduler and fake launcher; claim filter on real SQLite.
- `agents-dst-and-real-run` (R13–R20) — DST sweep, trace conformance, HITL real run.
- Model: `.scratch/waiter-board/model/agents-plan.mjs` + `agents-plan-mutants.mjs` (398 states, 5/5 killed), `agents-guard.mjs` + `agents-guard-mutants.mjs` (296 states, 5/5 killed), composed in `waiter-board.mjs` (61,353 states, PASS). Eliminated counterexamples: force submit past a blocker; resume across programs or past 200k; warnings escalating; endless revise; starting on a paused card; following an injected card; a hung run never ending.
- DST seams: virtual clock, seeded ids, scripted `JudgeRunner`, fake launcher (exit code, error text, hang), real temp-dir SQLite with strict close and cleanup; sweep `DST_SEEDS=300`; replay one seed with `DST_SEED=<n>`.

## Out of scope

- The quick loop that ships without a person, YAML blueprints (ticket 16).
- Board screens, Approve and Hand over buttons, Yes/No buttons for a member's request, scripted judge and headless launcher for the CLI journey (ticket 11).
- Docker runner (ticket 13).
- Running implementer and reviewer guides on a real model.
- Per-role or per-card models.

## Decisions

- D80: real run plus automated tests — settled by: choice Q1 — depends on: none
- D81: one `TKITCHEN_WORKER_MODEL` — settled by: choice Q2 — depends on: none
- D82: stored session in `kitchen.db`, resume rules, 20 MB cap — settled by: choice Q3, Q15 — depends on: D81
- D83: hard block, three blocked checks escalate — settled by: choice Q4 — depends on: D84
- D84: findings list with two levels — settled by: choice Q5, Q14 — depends on: none
- D85: judge-written summary + `chat_search` — settled by: choice Q6 — depends on: D87
- D86: judge sorts pings; quick → plan loop; `PLAN_LOOP` placeholder for ticket 16 — settled by: choice Q8 — depends on: D88
- D87: `JudgeGrant` + `JudgeGate` in-process — settled by: choice Q9 — depends on: none
- D88: owner opens, member goes through the owner — settled by: choice Q7 — depends on: none
- D89: failure rules in the dispatcher, two runners — settled by: choice Q10 — depends on: none
- D90: migration of old concerns — settled by: choice Q11 — depends on: D84
- D91: `unpause` judge move, owner only — settled by: precedent `modules/plans/lib/check-moves-legality.ts` → `checkEscalation` — depends on: D89
- D92: owner's answer to an escalation becomes `decide_escalation` (revise) on the owner's behalf, author from the chat store — settled by: precedent map D58 — depends on: D83
- D93: guides embedded in the CLI and served by a `guide` route — settled by: choice Q12, Q13, Q17 — depends on: none
- D94: member request → `escalate` to the owner; `plan` with no open plan opens one in the replay — settled by: choice Q18 — depends on: D88
- D95: separate session-upload route with its own cap; other `/v1/tk` routes keep 1 MiB — settled by: code `modules/board-http/lib/adapters/tk-http.ts` → `MAX_BODY_BYTES` — depends on: D82
