# tkitchen

## Priority-1 Security & Secrets Stop-Rule

**This rule overrides all task, debug, and push instructions.** Never print, commit, log, or leak secrets, tokens, connection strings, customer PII, or private company data into git history, `.scratch/`, logs, or public repos. If unsure or if routine work exposes sensitive data, **stop**, keep it out of git and logs, and alert the user privately.

tkitchen (the kitchen, named to sit beside tstack) hosts the **Dynamic Fabric Boot Kernel** (`/` shell + gated SQLite Durable Object facets on `http://127.0.0.1:8790` / `https://fabric.ailau.org`), **Waiter Board** (`/board`, kanban where each card is a chat thread and `@waiter` creates a Trigger; roadmap in `.scratch/waiter-board/map.md`), and **Triggers** routing from git, the forge, tstack, and board workspaces. It grows as modules under `modules/`.

## Code layout and checks

- Read [docs/MODULES.md](docs/MODULES.md) before adding or moving code; it describes our module layout and seams. Keep `modules/testing/` free of imports from other modules (`testing-is-pure`) and place module-owned test fakes in `modules/<name>/testing.ts` (`testing-entry-only-from-tests`). Reviews also apply [CODING_STANDARDS.md](CODING_STANDARDS.md).
- `pnpm run check` is the fast edit-loop gate: static checks (lint, types, seams, structure, knip, format, canaries, gate, web) run in parallel, followed by direct-module unit tests (no coverage) and direct-module smoke sim (`scripts/test-scope.ts`, scoped to `TSTACK_CHECK_BASE`, last passing stamp `last-green-sha`, dirty working tree, or `HEAD~1`). `pnpm run check --all` is the full `indicate` gate: full tests with V8 `--coverage`, full deep sim, and Tier-2 `altered` (`pnpm altered --changed`), writing `full-pass-sha` on clean `HEAD`. The `gate` step (`scripts/gate-integrity.ts`) rejects orphan/hollow/`.skip`/`.only` tests, dead altered targets, unwired Vitest configs, and `.sim.ts` modules without `*.altered.ts` controls. `pnpm run check --merge` (and the `main`-only `pre-push` hook) passes immediately when clean `HEAD` matches `full-pass-sha` or runs `--all` otherwise. Its last line is its verdict: `RESULT: PASS` or `RESULT: FAIL (<failed steps>)`. `pnpm run check --job=<step>` runs one step, and `pnpm dst <smoke|replay|changed|deep>` runs focused DST commands. `.tstack/checks.json` runs only `pnpm check` with `tests.required: false` so checks never run twice. See [docs/check-architecture.md](docs/check-architecture.md). Commit first, then run `pnpm run check` once before you finish; it must exit 0.
- Parallel work on one host: before editing concurrently across worktrees/sessions, run `pnpm claim list` and `pnpm claim acquire <id> --files <paths>` (auto-expires in 2h, stored in `<git-common-dir>/agent-claims/`). Avoid editing shared append-only index/journal files mid-branch; append just before merging to `main` and touch only your affected row.
- Commit through Lefthook, never with `--no-verify`. The pre-commit hook fixes formatting on staged files and checks lint, types and seams. It uses the ratchet instead of `oxlint --fix`, so it does not rewrite existing lint debt. Fix those by hand. The hook refuses a partially staged file: stage or revert the whole file.
- Never loosen a lint rule, a seam rule, a `tsconfig.json` flag or a test to get the check green. Fix the code. Every lint category is an error; a rule is turned off only for a contradiction or a false positive, with its reason in [docs/lint-opt-outs.md](docs/lint-opt-outs.md), in the same commit. An inline `oxlint-disable`, `@ts-expect-error`, `oxfmt-ignore` or `prettier-ignore` passes only when [lint/allowed-directives.json](lint/allowed-directives.json) lists it for that file with a reason.
- Each guard has a canary in `lint/canary/`: a planted violation that `pnpm canaries` expects its guard to report. A new local rule in `lint/rules/` needs its canary at `lint/canary/modules/canary/lib/<rule>.ts`; `scripts/canaries.ts` finds it by the rule's name.
- Behavioral invariants have per-module negative/positive controls in `modules/<name>/tests/**/*.altered.ts` (`BehavioralControl` from `modules/testing`). Run `pnpm altered [--list | --changed | <module>]` to verify targeted tests/sims fail for the exact expected reason in an isolated temp copy.
- `pnpm lint` refuses any increase in violations per file and rule against [lint/baseline.json](lint/baseline.json). Regenerate the baseline with `pnpm lint:baseline` when paying down existing debt; do not raise allowances to make a check pass.
- Local Fabric (`pnpm run fabric:dev` on `http://127.0.0.1:8790`): `/` hosts the persistent Fabric Shell + Home landing page and `/board` hosts Waiter Board (`pnpm run build:web && pnpm run fabric:sync` updates host assets). Sibling apps (`/ui-kit`, `/projections`, `/memory`) self-publish UI + API directly into `Boot` SQLite `version_assets` via their own `fabric:publish` / `fabric/publish.mjs` scripts.

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo: `GLOSSARY.md` at root. See `docs/agents/domain.md`.

## UI

- Waiter Board (`src/`) consumes the shared **`tstack-ui-kit`** package (`@import "tstack-ui-kit/styles.css"`, `tstackUi()` Vite plugin, `ThemeProvider`/`ThemeToggle` syncing `localStorage["tstack-ui:theme"]`). Do not re-add local UI primitive copies or direct Tailwind dependencies here; add new reusable primitives in `tstack-ui-kit` first.
- Verify UI changes with `pnpm run verify:ui` (zero-dep CDP property runner in `scripts/verify-board-ui.ts`; do not install `@playwright/test` here).
