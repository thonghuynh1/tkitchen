---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D39, D40]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

This is a probe that gates the slice. It proves that tkitchen can start a bare Pi SDK session, pinned at 1.7.0, that reaches the user's Claude subscription through my-pi's `pi-claude-bridge`, and that the session has `decide` as its only tool. It also records the numbers the rest of the slice relies on. If the probe fails, **stop** and report to the user (assumption A-003). Do not pick another provider. Covers **D40** (dependencies, pins, import boundary, session options, readiness) and the **D39** overlap probe.

This is an enabling issue, not a vertical slice: every later judge issue is wasted if the bridge cannot be reached from tkitchen. Its consumer is issue 20 (the real Pi judge).

## Implementation map

### Accepted decisions (carry verbatim)

- **D40**: tkitchen adds `@earendil-works/pi-coding-agent` at exactly `1.7.0` (dependency, `package-lock.json` committed) and `typebox` at exactly `1.3.27` (the SDK's own version), because the `decide` schema imports it. The only files that import either are under `modules/judge/lib/adapters/` (`pi-judge.ts`), behind `JudgeRunner`.
  - Session: `createAgentSession({ cwd: kitchenHome(), tools: ["decide"], customTools: [decideTool], sessionManager: SessionManager.create(kitchenHome(), <kitchenHome>/sessions/judge), resourceLoader: <loader with no skills, prompt templates, context files or packages; extensions = TKITCHEN_JUDGE_EXTENSIONS only>, model })`, then `bindExtensions({})`.
  - MCP: the `tools` allowlist alone does not drop MCP tools. MCP stays out because the loader loads no MCP extension.
  - Model: required and explicit. On this host it is `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-opus-5-5`, with no fallback to Pi's default.
  - Readiness: `check()` passes only when that model resolves and its bridge profile reports ready, without sending a prompt. Otherwise it returns NotReady with the reason.
- **D39**: one judge session at a time per host by default (`TKITCHEN_JUDGE_MAX_PARALLEL=1`), because pi-claude-bridge keeps process-wide session state. Raise it only after this issue's overlap probe passes.
- **A-003** (assumption under test): a bare SDK session that loads only my-pi's account extension and pi-claude-bridge resolves `claude-bridge-2/claude-opus-5-5`. my-pi's code is built against Pi 1.5.2 but must run under Pi 1.7.0.

### Contracts this issue creates (ledger "Slice 3 cut")

Create `modules/judge/` with `lib/contract.ts`, `index.ts`, `adapters.ts` and `lib/adapters/`. Export it from the root `index.ts` and add `judge` to the module list in `docs/MODULES.md`: "judge (the card's judge: hold, sessions, moves, the router, and the Pi runner behind `JudgeRunner`)".

```ts
// modules/judge/lib/contract.ts
export type JudgeMove = { kind: "reply"; to: number; text: string } | { kind: "escalate"; to: number; reason: string };
export type JudgeReadiness = { ready: true; model: string; contextWindow: number } | { ready: false; reason: string };
export interface JudgeInput { sessionId: string; cardId: string; prompt: string; pingSeqs: number[] }
export type JudgeResult =
  | { ok: true; moves: JudgeMove[]; tokens: number | null; sessionFile: string | null }
  | { ok: false; reason: "error" | "no-decide" | "aborted"; detail: string; sessionFile: string | null };
export interface JudgeRunner {
  check(): Promise<JudgeReadiness>;
  run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeResult>; // settles only once the session is idle
}
```

- `pi-judge.ts` (probe form) has a `PiJudgeRunner` with `check()` working and `run()` doing one session with a `decide` tool. In probe form, `decide` accepts any `{ moves }` array; validation comes in issue 20.
- `scripts/judge-probe.ts` is run as `node --env-file-if-exists=.env scripts/judge-probe.ts`. It imports the runner through `modules/judge/adapters.ts`.
- Env: `TKITCHEN_JUDGE_MODEL` (required; missing → NotReady `TKITCHEN_JUDGE_MODEL is not set`) and `TKITCHEN_JUDGE_EXTENSIONS` (extension file paths split on `path.delimiter`). On this host they point at `F:/MyWork/my-pi` (account extension and `node_modules/pi-claude-bridge/src/index.ts`).

### Grounding (copied)

- GROUND-009: the Pi SDK is at `C:/Users/Admin/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`; `docs/sdk.md` covers `createAgentSession`, `SessionManager`, the resource loader, and the "Codemode and MCP" section.
- GROUND-016: my-pi's account extension registers the `claude-bridge-N` clones at load and binds the bridge registry on `session_start` (`my-pi/extensions/account.ts:592-607`). Clones carry `apiKey: "not-used"` and check profile readiness at stream time (`lib/claude-providers.ts:54-93`). my-pi's own `node_modules` has Pi 1.5.2. `createAgentSession` takes a `Model`, not a string. Extensions start in `bindExtensions()`.
- GROUND-020: pi-claude-bridge keeps process-shared session maps and a global stream, cleared on some session starts and on shutdown (`pi-claude-bridge/src/index.ts:244,2473-2504,2569-2572,2634-2648`). Pi's extension shutdown is separate from `session.dispose()`.
- GROUND-021: Pi uses an explicit `tools` list as `allowedToolNames` (`sdk.js:148-161`). It filters registered MCP tools only when the list is empty or names an `mcp__` entry (`agent-session.js:223-227`). `bindExtensions(bindings)` reads its argument.

### What to measure and record

Append a `## Slice 3 probe (issue 12)` section to `.scratch/waiter-board/ledger.md` with:
- the resolved provider and model;
- `getActiveToolNames()`;
- the tool names Claude Code receives through the bridge;
- whether Claude Code loads any setting sources;
- time to first text, to the first valid `decide` and to the final reply, plus tokens, on a 3-entry chat and on a ~43k-token chat;
- the overlap result: two sessions, one aborted mid-run while the other finishes a `decide` call. Does the second still get its `decide` result?
- `check()` with the login present and with it absent;
- the context window reported for the model.

### Mechanics left to implementer

- how `check()` reads the bridge profile readiness, without a prompt (record the choice in the probe section);
- the probe script's output format;
- how the fixture chat is built.

## Acceptance criteria

- [ ] Pins are exact and the import boundary holds
  - Run: `node -e "const p=require('./package.json');console.log(p.dependencies['@earendil-works/pi-coding-agent'],p.dependencies['typebox'])"` and `git grep -l "@earendil-works/pi-coding-agent\|from \"typebox\"" -- modules src sim scripts index.ts`
  - Expected: the first command prints `1.7.0 1.3.27`. The grep lists only `modules/judge/lib/adapters/*.ts` (plus `scripts/judge-probe.ts` only if it imports types; it must import through `modules/judge/adapters.ts`).
  - Fails when: a caret range is used, or another file imports the SDK.
- [ ] The judge session resolves the bridge model, and `decide` is the only tool on both sides
  - Run: `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-opus-5-5 node --env-file-if-exists=.env scripts/judge-probe.ts`
  - Expected: the output shows the model `claude-bridge-2/claude-opus-5-5`, `getActiveToolNames() = ["decide"]`, the bridge-side tool list `["decide"]` (no `mcp__*`, no built-ins), and one valid `decide` call on the 3-entry chat.
  - Fails when: another model answers, or any other tool is visible to the model.
- [ ] `check()` tells ready from not ready without sending a prompt
  - Run: the probe's readiness step, with the login present and then with the bridge profile unavailable (and separately with `TKITCHEN_JUDGE_MODEL` unset)
  - Expected: `{ ready: true, model: "claude-bridge-2/claude-opus-5-5", contextWindow: <n> }`, then `{ ready: false, reason: <bridge reason> }`, then `{ ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" }`. No session file is written during `check()`.
  - Fails when: `check()` sends a prompt, or reports ready without a login.
- [ ] The numbers are in the ledger
  - Run: `grep -n "Slice 3 probe (issue 12)" -A20 .scratch/waiter-board/ledger.md`
  - Expected: every item listed under "What to measure and record" has a value. The overlap result says whether `TKITCHEN_JUDGE_MAX_PARALLEL` can be raised; the default stays 1 either way.
  - Fails when: an item is missing.
- [ ] Stop rule
  - Expected: if any of the three criteria above fails, the issue ends as `needs-info` with the failing output, and the user is told. No other provider is configured.
- [ ] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes. `npm run seams` accepts `judge` and its single SDK import folder.

## Blocked by

None - can start immediately. It runs on this machine with the user's Claude login present (A-001 confirmed).

## Comments

### Independent QA (2026-12-03)

- verdict: fail
- Reviewed commit: `96141ad96c389dc6b45a519640973d987c69f61c`.
- The exact pins, import boundary, live decide-only Sonnet bridge, all three readiness states, ledger, approved resolver change and recorded rename passed. No alternate provider was tried.
- `npm run verify` did not pass end to end. The first attempt passed 274 tests and 25 simulations but hit the 300-second command wrapper cutoff before the web build. A fresh attempt with a longer limit exited 1: `scripts/tests/seams.test.ts:70` exceeded its 5-second timeout and `modules/board-http/tests/web-e2e.test.ts:524` never saw the live chat message. The production `seams` command passed in both runs.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-12-qa-96141ad/report.md`.

### Engineer fix (2026-12-03, repair round 1)

- Fix commit: `9c81f7eac48682302545b67fa6ba1e957d50004b` on top of `96141ad`. One line in `scripts/tests/seams.test.ts`: the clean-tree test now has a 30s budget instead of the 5s default. It is the first dependency-cruiser run in its file (414ms warm) and took 6635ms under parallel load. The assertion is unchanged. No lint config, checker, baseline, or product code changed.
- Neither failing test was touched by issue 12. The board-http e2e failure was not reproduced in clean runs, so that file is unchanged.
- `npm run verify` via `run-check --fresh --timeout 1200` passed twice with no other test run started by me: at `96141ad` and at `9c81f7e`, each 274/274 tests, 25/25 sims, seams clean (237 modules), web build passed.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-12-fix-9c81f7e/report.md`. Ready for qa12 re-review.

### Independent QA re-review (2026-12-03, repair round 1)

- verdict: pass
- Reviewed commit: `9c81f7eac48682302545b67fa6ba1e957d50004b`.
- The exact pins and adapter-only imports passed. The fresh Sonnet bridge probe returned one valid `decide` on the three-entry fixture, exposed no other tools, and distinguished ready, login absent, and model unset without writing a session file. The committed ledger contains every requested observation and the recorded `JudgeOutcome` rename.
- The dependency-cruiser diff contains only the approved resolver change. The aggregate `npm run verify` and all nine named gate checks replayed successfully at the reviewed commit, including 274 tests, 25 simulations, clean seams, and the web build. No source files were edited during re-review.
- Evidence: `C:/Hackathon/tkitchen/.verification-evidence/issue-12-qa-9c81f7e/report.md`.
