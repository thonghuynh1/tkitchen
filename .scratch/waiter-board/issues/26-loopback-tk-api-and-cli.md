---
repo: F:/MyWork/tkitchen
slice: 5
parent_tickets: [09-plans-move-by-themselves]
covers_decisions: [D73, D76]
status: open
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

- [ ] `startTkServer` binds strictly to `127.0.0.1:0` and `startBoardServer` exposes zero `/v1/tk/*` routes.
- [ ] Requests with missing, invalid, or revoked `RUN_TOKEN` return `401` and write nothing (`INV-024`).
- [ ] Requests where `:planId` does not match the token's `plan_id`, or where role/step scope is violated (e.g. `verifier` calling `plan/save`, or `implementer` for `step-a` touching `step-b`), return `403` and write nothing (`INV-024`).
- [ ] `POST .../work/finish` revokes the token immediately (a subsequent call with the same token returns `401`), releases any step hold, and fires `onWrite`.
- [ ] `tkitchen plan|work|question|step` CLI commands work end-to-end against `startTkServer`, printing valid JSON and exiting 0 on success / 1 on error.
- [ ] `pnpm run check --job=lint`, `--job=types`, `--job=tests` exit 0.
