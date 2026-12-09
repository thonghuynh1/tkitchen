---
repo: F:/MyWork/tkitchen
slice: 5
parent_tickets: [09-plans-move-by-themselves]
covers_decisions: [D73, D76]
status: closed (QA passed at 536f187 re-review)
blocked_by: [25-work-store-and-dispatcher-triggers]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 5
- Plan: `.scratch/waiter-board/plans/09-plans-move-by-themselves.md` → Step 2 `tk-api-and-cli`
- Originating ticket: `.scratch/waiter-board/wayfinder/09-plans-move-by-themselves.md#slice-5--plans-move-by-themselves`

## What to build

Build the separate loopback-only internal HTTP server (`startTkServer` in `modules/board-http`, bound strictly to `127.0.0.1:0` so it is never reachable via the public Cloudflare Tunnel port) serving `/v1/tk/plans/:planId/...` authenticated by `sha256(Bearer rawToken)`. Add the `tkitchen plan|work|question|step` CLI verbs in `modules/cli` that talk to `TK_URL` with `TK_RUN_TOKEN`, print JSON, and return non-zero exit codes on errors.

Covers `09-plans-move-by-themselves/R3`, `R4`, `R9 (INV-024)`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D73**: Separate loopback-only internal HTTP listener (`127.0.0.1:0`) inside `tkitchen board`; never mounted on the public board server (`startBoardServer`). Every `/v1/tk/plans/:planId/...` request hashes `Authorization: Bearer <rawToken>` with SHA-256, checks active `plan_run` (`401` if missing/revoked), verifies `route planId === token.plan_id` and role/step scope (`403` on mismatch), executes the `SqlitePlanStore` operation, and invokes `onWrite(planId)` to wake `PlanRouter` and `Dispatcher` immediately.
- **D76**: Routes carry `:planId` so multiple concurrent runs across different cards are isolated and double-checked against `RUN_TOKEN`.
- **Brief Agent decides**: JSON response envelopes and field formatting follow repo conventions (`{ ok: true, ... }` / `{ ok: false, error: "..." }`).
- **Global constraints**: Avoid all `CONTEXT.md` `_Avoid_` words (`worker`, `result`, `event`, `handler`, `message`, `target`, `parent`, `sync`, `channel`) in identifiers. Keep files ≤ 800 lines.

### Routes (`/v1/tk/plans/:planId/...`)

- `POST /v1/tk/plans/:planId/work/start` → marks run `running`, claims step hold if `stepKey` is set, returns `{ work, plan, step, brief, notes, resumeFrom }`.
- `POST /v1/tk/plans/:planId/work/finish` → body `{ concern?, sessionFile? }`; marks run `finished` (`clean` or `concern`), revokes token, releases step hold, triggers `onWrite`.
- `GET /v1/tk/plans/:planId/plan/load` & `GET /v1/tk/plans/:planId/plan/checkout` → returns current plan snapshot / steps / questions / notes.
- `POST /v1/tk/plans/:planId/plan/save` → saves revision via `SqlitePlanStore.save` (allowed for `planner` role only), triggers `onWrite`.
- `POST /v1/tk/plans/:planId/question/add` & `POST /v1/tk/plans/:planId/question/answer` → adds/answers plan question, triggers `onWrite`.
- `POST /v1/tk/plans/:planId/step/update` & `POST /v1/tk/plans/:planId/step/validate` → records step progress / PR URL / review verdict or plan validation verdict (`verifier`/`reviewer` scope enforced), triggers `onWrite`.

### CLI verbs (`modules/cli`)

- `tkitchen plan load|checkout|save [--base-rev <n>] [--file <path>]`
- `tkitchen question add|answer ...`
- `tkitchen work start` / `tkitchen work finish [--concern <text>] [--session-file <path>]`
- `tkitchen step update|validate ...`
- Reads `TK_URL` and `TK_RUN_TOKEN` (and `TK_PLAN_ID` / `WORK_ID` from env or flags), sends JSON HTTP requests, prints JSON to stdout, exits 1 with JSON error on 4xx/5xx/network failure.

### Files

- `modules/board-http/lib/adapters/tk-server.ts` (and route helpers), exported via `modules/board-http/adapters.ts`, `modules/board-http/tests/tk-server.test.ts`.
- `modules/cli/lib/parse.ts` (and `parse-tk.ts` helper), `modules/cli/lib/adapters/tk-client.ts`, `modules/cli/tests/tk-cli.test.ts`.

## Acceptance criteria

- [x] `startTkServer` binds strictly to `127.0.0.1:0` and `startBoardServer` exposes zero `/v1/tk/*` routes.
- [x] Requests with missing, invalid, or revoked `RUN_TOKEN` return `401` and write nothing (`INV-024`).
- [x] Requests where `:planId` does not match the token's `plan_id`, or where role/step scope is violated (e.g. `verifier` calling `plan/save`, or `implementer` for `step-a` touching `step-b`), return `403` and write nothing (`INV-024`).
- [x] `POST .../work/finish` revokes the token immediately (a subsequent call with the same token returns `401`), releases any step hold, and fires `onWrite`.
- [x] `tkitchen plan|work|question|step` CLI commands work end-to-end against `startTkServer`, printing valid JSON and exiting 0 on success / 1 on error.
- [x] `pnpm run check --job=lint`, `--job=types`, `--job=tests` exit 0.

## Implementation notes (eng26, 83bbad5)

- Server: `modules/board-http/lib/adapters/tk-*.ts`; `startTkServer({ store, clock, onWrite })` binds `127.0.0.1` port 0. `startBoardServer` answers 404 for any `/v1/tk/` path.
- Roles per route: plan/save, question/add, question/answer = planner (answer needs onBehalfOf); step/update = implementer (start, submit_for_review, rework, fail, release) or reviewer (review_start); step/validate = verifier (ready|not_ready plan validation) or reviewer (approve|request_changes|comment); work/start, work/finish, plan/load, plan/checkout = any role. A body `stepKey` that differs from the run step gives 403.
- CLI: `tkitchen plan|question|work|step ...`; env TK_URL, TK_RUN_TOKEN, TK_PLAN_ID or flags --url --token --plan-id. WORK_ID is not read (the token already names the work). Errors print `{ok:false,error}` on stdout and exit 1; usage errors exit 2.
- Findings for later steps: (1) `question/answer` acts as the judge for the member named in `onBehalfOf` (a `github:<id>` user id, required) only when the host-supplied `hasMemberAnswer({ planId, run, member, number, answer })` returns true; `startTkServer` requires that port, so a planner token alone can never attribute an answer to a member (403 otherwise, nothing written). Issue 28 must supply it from the judge store (a member chat answer the judge recorded for this card and question). (2) Run ids must match the session id pattern (alphanumeric, 16+ chars, no hyphens) because the run id is the step session; the Dispatcher must mint ids that way, else tk calls needing an agent return 500. (3) `work/start` moves a `starting` run to `running` with a null handle; the Dispatcher should record its handle before the launched pi can call it, since `startRun` only works from `starting`. (4) `finishRun` nulls `session` on every step it held, including `ready_for_review` and `changes_requested`, so a later `rework` by a new run has no holder; this is issue 25 store behaviour.
- Opt-outs added in .oxlintrc.json and docs/lint-opt-outs.md for tk-http.ts, tk-server.ts, tk-client.ts.
- Evidence: .verification-evidence/issue-26-eng-83bbad5/. Gate: `pnpm run check` RESULT: PASS at 83bbad5 via run-check.

## QA (83bbad5)

Verdict: fail. `question answer` exits 1 with HTTP 409 for an open question under a valid planner run. The route admits only planners, which it maps to agents, while the plan store only permits the owner or a judge answering for a member. The other acceptance criteria passed in the focused tests, the independent CLI probe, or the proven gate.

Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue-26-qa-83bbad5/report.md` and sibling `transcript.jsonl`.

## QA re-review (98fbbe7)

Verdict: fail. The real CLI now records an answer with the known fixture owner's attribution and wakes the plan once. Code review found that the route makes a judge actor from a planner token and a format-validated request field, without trusted proof of whose answer it is. This does not preserve Q5/D58's owner-or-judge-for-a-member rule. The pinned full gate replayed green.

Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue-26-qa-98fbbe7/report.md` and sibling `transcript.jsonl`.

## QA re-review (536f187)

Verdict: pass. The same answer request was denied without host evidence (HTTP 403, CLI exit 1, no mutation or wake) and accepted once the host fixture supplied an exact matching record (CLI exit 0, attribution persisted, one wake). The pinned full gate replayed green. Issue 28 still owns production wiring of the evidence port.

Evidence: `F:/MyWork/tkitchen/.verification-evidence/issue-26-qa-536f187/report.md` and sibling `transcript.jsonl`.
