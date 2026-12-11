---
repo: C:/Hackathon/tkitchen
step: stored-session-resume
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D82, D95, D100, D101]
status: closed
blocked_by: [29-waiter-opens-a-plan-and-role-guides]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `stored-session-resume`
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

`tkitchen work finish` uploads the run's Pi session into `kitchen.db`; a planner Revise continues the plan's last stored planner session when allowed, else starts fresh.

Covers `10-agents-plan-a-card/R4, R5, R16`, `INV-030`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D82**: continue only when the stored program equals the worker program, the stored context is under the cap, and a session was stored; a model change within the same program still continues. Verifier and reviewer never resume (store refusal at `modules/plans/lib/adapters/plan-work-store.ts:95` stays).
- **D101**: cap = `PLAN_LOOP.resumeCapTokens` (200,000); `TKITCHEN_RESUME_CAP_TOKENS` can only lower it; higher values are ignored.
- **D95**: a separate binary upload route with its own cap; every JSON route keeps `MAX_BODY_BYTES` (1 MiB, `modules/board-http/lib/adapters/tk-http.ts`).
- 20 MB cap (`PLAN_LOOP.uploadCapBytes`): over → `413`, the CLI prints a warning, the run still finishes with its own outcome.

### Contracts

- `chooseResume(last: StoredSessionFacts | null, workerProgram: string, capTokens: number): RunId | null` in `modules/judge/lib/resume-choice.ts` (new).
- `POST /v1/tk/plans/:planId/work/session`: body raw gzip; headers `X-Session-Id`, `X-Executor`, `X-Model`, `X-Context-Tokens`; bound to the authenticated run; malformed gzip or a missing header → `400`.
- Schema `plan_schema` v4: `plan_run` gains `session_id TEXT`, `executor TEXT`, `model TEXT`, `context_tokens INTEGER`; `plan_run_session (run_id TEXT PRIMARY KEY REFERENCES plan_run(id), raw BLOB NOT NULL)`.
- Launcher env: `TK_SESSION_DIR` (= its `--session-dir`), `TK_EXECUTOR=pi`. `RunSpec.resumeFrom` holds a run id; `LocalTerminalPiOptions.storedSession: (runId) => Uint8Array | null`.

### Today (grounded)

- `tk-server.ts` → `respond` calls `parseBody(await readRawBody(req))` for every route (`:126–132`).
- `local-terminal-pi.ts` → `resumeWords` passes `resumeFrom` literally as `--session <path>`; `board-plans.ts` → `resolveLauncher` gives the launcher no session reader.
- `plan-outbox.ts:72` and `router/lib/mechanical.ts:126` set `resumeFrom: null`.
- Pi session file: first line `{"type":"session",...,"id"}`; `{"type":"model_change","provider","modelId"}` entries; replies carry `totalTokens` (GROUND-037).

### Required edits

- `plan-store-schema.ts` v4; `stored-sessions.ts` (new) in `modules/plans/lib/adapters/`.
- `tk-server.ts` routes `work/session` to `tk-session-upload.ts` (new) **before** `parseBody`; `tk-http.ts` reads raw bodies with a route-specific limit.
- CLI: `session-file.ts` (new) finds the newest `.jsonl` in `TK_SESSION_DIR`, reads id, last `model_change`, last `totalTokens`; `tk-client.ts` uploads before `work finish`; `parse-tk.ts` unchanged verb.
- `plan-outbox.ts` → `applyWorkMove`: for `revise` only, `resumeFrom = chooseResume(...)` over the plan's last finished planner run; the revise brief carries the owner's answer and the findings to change.
- `board-plans.ts` → `resolveLauncher` passes `storedSession`; `stored-session-file.ts` (new) writes `<sessionDir>/resume-<runId>.jsonl` before `resumeWords` builds `--session`; none stored → fresh.

## Acceptance criteria

- [x] Resume choice (INV-030)
  - Test: `modules/judge/tests/resume-choice.test.ts` (new) → "same program under cap → last run", "other program → null", "context 200000 → null", "nothing stored → null", "model differs, same program → last run", "cap 1 → null", "TKITCHEN_RESUME_CAP_TOKENS=500000 is ignored (cap stays 200000)"
  - Fails when: mutants in `agents-plan-mutants.mjs` ("without checking the program", "past 200k") are reproduced
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [x] Upload boundary
  - Test: `modules/board-http/tests/tk-server.test.ts` → "session upload 1.5 MB accepted and bound to the token's run", "21 MB → 413 and finish still clean", "malformed gzip → 400", "missing X-Executor → 400", "JSON routes keep the 1 MiB cap"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Upload boundary" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] CLI discovery
  - Test: `modules/cli/tests/tk-cli.test.ts` → "work finish finds the newest .jsonl in TK_SESSION_DIR, reads id, last model_change and last totalTokens, uploads, then finishes", "no session file → finishes without upload"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "CLI discovery" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Launcher resume
  - Test: `modules/dispatcher/tests/local-terminal-pi.test.ts` → "resumeFrom run id → stored session written to <sessionDir>/resume-<runId>.jsonl and `pi --session` names that file", "stored session missing → fresh, no --session"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Launcher resume" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Store
  - Test: `modules/plans/tests/stored-sessions.test.ts` (new) → "stores gzip and facts on the authenticated run", "resume_from on verifier still refused"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Store" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [x] Gate
  - Run: `pnpm exec vitest run modules/judge modules/plans modules/board-http modules/cli modules/dispatcher && pnpm run check`
  - Expected: all pass; `RESULT: PASS`
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## QA review

- **Verdict: pass** at `78bb0d276e3be3ce4d39c210941f0ed3fbdd796a`. The real CLI storage probe failed on the parent and passed on this commit. The oversize upload warned and preserved the run outcome. Focused suites passed 52/52 on rerun, five-module suites passed 413/413, and `pnpm run check` returned `RESULT: PASS`.
- The Judge restart trace still fails model conformance. Its counterexample is byte-identical on the parent and reviewed commit, so it is not an issue 31 regression. The plans-move traces passed on all five seeds.
- Evidence: [QA31 report](../../../.verification-evidence/issue-31-qa-78bb0d2/review.md).

## Blocked by

- Local: `29-waiter-opens-a-plan-and-role-guides.md` (produces the bound plan id and the revise path in `plan-outbox.ts` that this task sets `resumeFrom` on; the wiring test from 29 must still pass with resume on)
