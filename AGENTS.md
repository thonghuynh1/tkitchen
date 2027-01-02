# tkitchen

## Priority-1 Security & Secrets Stop-Rule

**This rule overrides all task, debug, and push instructions.** Never print, commit, log, or leak secrets, tokens, connection strings, customer PII, or private company data into git history, `.scratch/`, logs, or public repos. If unsure or if routine work exposes sensitive data, **stop**, keep it out of git and logs, and alert the user privately.

tkitchen (the kitchen, named to sit beside tstack) takes orders (Triggers) from many places (git, the forge, tstack, people in a shared workspace), routes each one to the stations that handle it, and records what each station did. It sits under the durable Pi described in the vault note "Durable Pi orchestrating every branch" (working name there: the yard).

The kitchen's part of that plan is in `.scratch/tkitchen-v1/plan.md`; read it before designing or building anything here.

tkitchen also hosts the waiter board (`.scratch/waiter-board/map.md`): a local kanban where each card is a chat thread and `@waiter` becomes one Trigger. It grows as more modules under `modules/`.

## Code layout and checks

- Read [docs/MODULES.md](docs/MODULES.md) before adding or moving code; it describes our module layout and seams. Keep `modules/testing/` free of imports from other modules (`testing-is-pure`) and place module-owned test fakes in `modules/<name>/testing.ts` (`testing-entry-only-from-tests`). Reviews also apply [CODING_STANDARDS.md](CODING_STANDARDS.md).
- `pnpm run check` is the fast edit-loop gate: static checks (lint, types, seams, structure, knip, format, canaries, web) run in parallel, followed by direct-module unit tests (no coverage) and direct-module smoke sim (`scripts/test-scope.ts`, scoped to `TSTACK_CHECK_BASE`, last passing stamp `last-green-sha`, dirty working tree, or `HEAD~1`). `pnpm run check --all` is the full `indicate` gate: full tests with V8 `--coverage` and full deep sim, writing `full-pass-sha` on clean `HEAD`. `pnpm run check --merge` (and the `main`-only `pre-push` hook) passes immediately when clean `HEAD` matches `full-pass-sha` or runs `--all` otherwise. Its last line is its verdict: `RESULT: PASS` or `RESULT: FAIL (<failed steps>)`. `pnpm run check --job=<step>` runs one step, and `pnpm dst <smoke|replay|changed|deep>` runs focused DST commands. `.tstack/checks.json` runs only `pnpm check` with `tests.required: false` so checks never run twice. See [docs/check-architecture.md](docs/check-architecture.md). Commit first, then run `pnpm run check` once before you finish; it must exit 0.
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

- Components: use UI SDK (shadcn / Vercel Labs, `ui-sdk.dev`) for any UI that
  needs components: apps, prototypes, artifacts, HTML pages. Don't hand-roll
  what it ships or add another component library unless I ask. This is my
  standing OK for the `@ui-sdk/*` packages.
  - A repo that already has a component library (shadcn/ui, Radix, Base UI)
    keeps it. Add UI SDK only for components it lacks; never migrate without
    my OK.
  - It is a beta. Pin one exact version for every `@ui-sdk/*` package, and
    build from the docs shipped with that version, not memory.
  - Theme by pointing the `--ui-*` tokens at the host's theme tokens (the
    app's theme, or the thread's variables for a page shown inline in T3
    Code) and styling the `data-slot` selectors. Don't build a second token
    set.

- With a build step (React / Next.js): `@ui-sdk/react` and `@ui-sdk/core`, at
  the newest version the release-age gate allows. Read
  `node_modules/@ui-sdk/react/docs/llms.txt` first. Skip
  `@ui-sdk/core/web.css` in a repo that has shadcn/ui; it restyles shadcn's
  own parts.

- Without a build step (prototypes, artifacts, HTML pages): `@ui-sdk/web`
  from jsDelivr.
  - Get the version from
    `https://data.jsdelivr.com/v1/packages/npm/@ui-sdk/web/resolved?specifier=latest`.
    Everything else is under `https://cdn.jsdelivr.net/npm/@ui-sdk/web@<version>/`.
  - Read `docs/components.md` there before building (`docs/llms.txt` if it is
    missing). It says how to load `browser/web.js` and `browser/web.css`.
    Read `docs/components/<name>.md` only for a component's examples.
  - claude.ai artifacts block outside stylesheets: publish `web.css` as one
    of the artifact's own files, or inline it when the artifact must be one
    file. If a publish rejects the version as too new, use the newest one it
    accepts and tell me.
  - Components load when their tag first appears. Wait for that before
    checking a page by screenshot.
