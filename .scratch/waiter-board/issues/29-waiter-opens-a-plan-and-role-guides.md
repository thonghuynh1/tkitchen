---
repo: C:/Hackathon/tkitchen
step: guides-and-plan-moves
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D81, D86, D88, D93, D94, D97, D102, D104]
status: closed
blocked_by: []
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `guides-and-plan-moves` (walking skeleton)
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

The waiter stops being reply-only. From a card with **no plan**, the Host owner's `@waiter plan <change>` makes the judge reply and `plan`; the outbox replay opens the Plan and queues a planner; the planner (on `TKITCHEN_WORKER_MODEL`, prompted to run `tkitchen guide`) saves revision 1 and adds a question, then finishes; the owner answers in chat; the judge records the answer on the owner's behalf plus `revise`; a second planner run saves revision 2 naming the answer; a verifier records `ready`; the router submits. Proven through the real board wiring with a scripted judge and the fake launcher.

Covers `10-agents-plan-a-card/R1, R2, R3, R8, R12, R13`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D88/D94/D97**: the judge sorts each ping. Owner change request → `reply` + `plan` naming that ping (`to`). A `plan` that would open a plan (none open on the card) and every `replan` must name a ping in the batch whose **chat-store author** is the Host owner, else `decide` refuses. A member's change request → `escalate` to the owner ("<member> asks to open a plan for <change>"). Plain question → `reply` only. A `plan` on the already-open plan (replacement after a failed run, D104) needs no ping. A committed plan move replays only against the plan id stored with it; if that plan has closed, nothing is written.
- **D86**: tiny test for `quick` (one-sentence fix, one module, no contract/schema/permission change, no open product question; in doubt `plan`); `quick` runs the plan loop with the owner's Approve until ticket 16.
- **D93/D102**: guides are built into the CLI. Workers run `tkitchen guide` (role from their token, `GET /v1/tk/plans/:planId/guide`); people run `tkitchen guide <role>` (no token). Every worker guide carries four hard stops (irreversible/destructive, unrequested security-sensitive, side effects outside the card's repo or branch, broken plan design → `tkitchen work finish --concern "<why>"` and stop) and forbids `gh pr create`, `az boards`, approving and merging. Verifier and reviewer guides state they get no brief. Planner gets `edit write`, limited by its guide to its plan checkout; loop: `tkitchen plan checkout` → write draft JSON → `tkitchen plan save --file`.
- **D81**: `TKITCHEN_WORKER_MODEL` (`provider/id[:thinking]`) → `pi --model <it>`; unset → no flag.
- **D86 placeholder for ticket 16**: `PLAN_LOOP` in `modules/plans/lib/workflow-settings.ts` (new): roles with guide and tools, gates `{ questions: true, verify: true, ownerApprove: true }`, `workerModelEnv: "TKITCHEN_WORKER_MODEL"`, `blockedChecks: 3`, `resumeCapTokens: 200_000`, `chatPushTokens: 20_000`, `chatBudgetTokens: 60_000`, `chatPageTokens: 8_000`, `uploadCapBytes: 20_971_520`, `noteAfterMs: 1_800_000`, `stopAfterMs: 7_200_000`, `failuresToPause: 3`; exported from `modules/plans/index.ts`.

### Today (grounded)

- `modules/judge/lib/plan-moves.ts` → `validatePlanMoves`: "plan moves require an open plan on the card". `modules/judge/lib/plan-outbox.ts` → `applyWorkFromPlan` cannot open one; `modules/cli/tests/board-plans-wiring-helpers.ts:104` pre-opens it.
- `modules/judge/lib/guide.md` and `prompt.ts` → `buildJudgePrompt` advertise only `reply`/`escalate`; the `decide` schema (`pi-judge.ts` → `moveSchema`) already accepts plan moves.
- `modules/judge/lib/adapters/pi-judge.ts` → `answerMoveSchema` has no `to`; `planMoveSchema`/`replanMoveSchema` have no `to`.
- `board-judge.ts` passes `owner: { login }` only; the owner id comes from `TKITCHEN_BOARD_OWNER_GITHUB_ID` (`run.ts` → `boardSignIn`).
- `modules/dispatcher/lib/run-spec.ts` → `runPrompt` (4-sentence bootstrap), `ROLE_TOOLS` (planner read-only); `local-terminal-pi.ts` → `piScript` (no `--model`).
- `modules/cli/lib/adapters/tk-client.ts` → `savedPlanBody` reads `{ answersRead, incorporates, ...plan }` from `--file`; `AnswerRead` = `{ number, answer }` (`modules/plans/lib/contract.ts:93–99`).

### Required edits

- `modules/judge/lib/contract.ts`: `JudgePlans.open(input: PlanOpenInput): "opened" | "refused"`; `JudgeRouterDeps.owner: { login; id: UserId | null }`.
- `pi-judge.ts`: `planMoveSchema.to` optional, `replanMoveSchema.to` required, `answerMoveSchema.to` required.
- `moves.ts` → `validateMoves`: ping-author binding above (author from the chat entries of the batch's pings, compared with `owner.id`).
- `plan-moves.ts` → `validatePlanMoves`: a lone opening `plan` is legal with no open plan.
- Commit: store `{ planId, moves }` in the committed moves JSON (`parseMoves` still accepts a bare array for old rows); `router.ts` live commit and `replayUnposted`, and `reply-poster.ts` → `commitAndPost`, pass `PostedSession.planId`. Keep `router.ts` ≤ 800 lines (extract if needed).
- `plan-outbox.ts`: `applyWorkFromPlan` opens the plan keyed by the judge session when none is open and writes only to the bound id; `replan` closes the bound plan through `PlanStore.act` (`close`) — `closeDenial` in `modules/plans/lib/plan-moves.ts` accepts a judge actor whose `onBehalfOf` is the Host owner — then opens a new plan keyed by the judge session (`open` idempotent on that key, so a crash between close and open opens it once) and queues a planner with `resumeFrom: null`; `applyAnswerMove` acts with `onBehalfOf` = the answering ping's chat-store author; a refused answer is posted as a waiter escalation.
- Guides: rewrite `modules/judge/lib/guide.md`; add `modules/judge/lib/guides/{planner,verifier,implementer,reviewer}.md` and `modules/judge/lib/role-guides.ts` → `roleGuide(role)`; export from `modules/judge/index.ts`.
- `buildJudgePrompt`: author role per ping line; legal-moves line lists `reply, escalate, plan, question, answer, revise, replan, instruct, rework`.
- `tk-routes.ts`: `GET /v1/tk/plans/:planId/guide`; `tk-work-ops.ts` → `startReply` adds questions with answers for planner runs.
- CLI: `guide` command kind in `modules/cli/lib/contract.ts` + `parse.ts` + `USAGE`, handled in `run.ts` before `runTk`; `tkitchen guide` (token) in `parse-tk.ts`.
- `run-spec.ts`: `runPrompt` = "Run `tkitchen guide` and do what it says"; `ROLE_TOOLS.planner` adds `edit`, `write`; `RunSpec.model` (`contract.ts`) set by `specFor` from `DispatcherDeps.workerModel`, read in `board-plans.ts`; `piScript` adds `--model`.
- Callers: `modules/dispatcher/tests/run-spec.test.ts:55–57` (role tools) — required edit.

## Acceptance criteria

- [ ] Owner opens a plan from nothing and reaches Submit through question, chat answer and revision 2
  - Run: `pnpm exec vitest run modules/cli/tests/board-plans-wiring.test.ts`
  - Test: `board-plans-wiring.test.ts` → "owner ping → plan → planner saves rev 1 and adds question 1 → finish → owner answers in chat → judge answer (answered by the owner) + revise → planner saves rev 2 with answersRead [{ number: 1, answer: "<chat answer>" }] and incorporates [1] → verify ready → submit"
  - Expected: one plan, status `pending_approval`, `current_rev = 2`, question 1 answered by the owner and incorporated in rev 2; starts with **no** pre-opened plan
  - Fails when: the outbox does not open a plan, or the answer is recorded as the judge, or the fixture pre-opens the plan
- [ ] Replan from pending approval
  - Test: same file → "plan pending approval → owner `@waiter replan …` → old plan closed, new plan opened, fresh planner (no resumeFrom) → question → answer → rev 2 → verify → second Submit"; plus `modules/judge/tests/plan-moves-outbox.test.ts` → "crash between close and open: replay opens the new plan once"
  - Expected: two plans for the card, the first `closed`, the second `pending_approval`; exactly one open plan at every step
  - Fails when: `closeDenial` refuses the judge, or replay opens two plans
- [ ] Owner binding is enforced in code
  - Test: `modules/judge/tests/moves.test.ts` → "plan naming a member's ping refused", "plan naming the owner's ping accepted", "mixed batch: owner plan + member reply accepted, member plan refused", "replacement plan on an open plan with no `to` accepted"
  - Expected: refusal reason names the ping; no `plan_work` row on refusal
  - Fails when: authority is read from model text or a single batch-wide actor
- [ ] Member request and plain question
  - Test: `board-plans-wiring.test.ts` → "member change request → escalate, no plan row", "plain question → reply only"; `plan-moves-outbox.test.ts` → "replay after the stored plan closed writes nothing", "an answer the store refuses is recorded as a waiter escalation, not dropped"
  - Expected: zero plan and work rows for the member and question cases
  - Fails when: "Member request and plain question" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Prompt and guides
  - Test: `modules/judge/tests/prompt.test.ts` → "each ping line names its author as owner or member", "legal-moves line lists reply, escalate, plan, question, answer, revise, replan, instruct, rework"; `modules/judge/tests/role-guides.test.ts` (new) → "every worker guide holds the four hard stops and forbids gh pr create, az boards, approve, merge", "verifier and reviewer guides say they get no brief"
  - Fails when: a guide misses any one hard stop or forbidden command
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [ ] Guide verbs and worker model
  - Test: `modules/cli/tests/tk-cli.test.ts` → "`tkitchen guide planner` prints the planner guide with no token", "`tkitchen guide` with a verifier token prints the verifier guide"; `modules/dispatcher/tests/run-spec.test.ts` → "prompt says run `tkitchen guide`", "model set → `--model <it>`, unset → no flag", "planner tools include edit and write; verifier tools do not"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Guide verbs and worker model" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Gate
  - Run: `pnpm exec vitest run modules/judge modules/board-http modules/dispatcher modules/cli && pnpm run check`
  - Expected: all pass; `RESULT: PASS`; `modules/judge/lib/router.ts` ≤ 800 lines
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## Blocked by

None - can start immediately.
