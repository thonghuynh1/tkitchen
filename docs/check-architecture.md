# Check and test architecture

This repository separates fast task verification from full merge verification.

## Two gates with two jobs

`pnpm check` is the fast task gate:

- Static checks (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, `gate`, and `web`) run in parallel using local binaries from `node_modules/.bin`.
- `gate` (`scripts/gate-integrity.ts`) fails on test files Vitest would never run (`*.spec.ts`, files outside include paths), hollow test files with no assertion, `.skip`/`.only`, altered controls whose command names a missing or non-gate test, and extra `vitest.*.config.ts` files no gate script references (`vitest.fabric.config.ts` is a declared opt-in run by `pnpm run fabric:e2e`).
- `canaries` also runs the verifier self-tests: artifact freshness, altered outcome/verdict evaluation, DST tri-state verdicts, and gate integrity.
- Unit tests run through `scripts/test-changed.ts` without V8 `--coverage`, selecting only tests affected by changed files.
- Deterministic simulation tests run through `scripts/sim-changed.ts` with the fast Hegel profile.

`pnpm check --all` is the full merge gate. It runs the full unit suite with V8 `--coverage` and full deterministic simulation tests with the deep Hegel profile, and adds the Tier-2 `altered` step (`node scripts/altered.ts --changed`). `altered --json=<path>` writes a receipt (`codeHash`, `headSha`, `verdict`) that `scripts/artifact-freshness.ts` can verify; zero changed controls reports `INCONCLUSIVE` (exit 0, or exit 1 with `--strict`). The `pre-push` hook on `main` enforces a full simulation pass before push.

## Why `.tstack/checks.json` runs one command

`tstack`'s check-gate runs every command in `required` plus a test runner when `tests.required` is `true`. Because `pnpm check` already runs the test suite, `.tstack/checks.json` lists `pnpm check` in `required` and sets `tests.required` to `false`. Commit changes before running `worker.ts run-check` so the check proof matches the committed `HEAD`.

## Why `modules/testing` must stay pure

`vitest related` walks file-to-file imports. If `modules/testing/index.ts` re-exports domain fixtures alongside generic test helpers, every test that imports a generic helper becomes coupled to every domain module behind those fixtures.

Two `dependency-cruiser` rules in `.dependency-cruiser.mjs` enforce this structurally:

- `testing-is-pure` forbids `modules/testing/` from importing any other module under `modules/`.
- `testing-entry-only-from-tests` restricts `modules/<name>/testing.ts` so only `tests/` folders and sibling `testing.ts` files can import module-owned fakes.

## Content-addressed SHA caching and stamps

Checks cache per-step passes by content-addressed input hashes in `<git-common-dir>/check-cache/` (`scripts/check-cache.ts`, bounded to 64 recent hashes per step and shared across worktrees), while legacy `node_modules/.cache/*-pass-sha` stamps continue tracking `last-green-sha` commit ancestry:

- `.scratch/` and `.verification-evidence/` are skipped completely; `docs/` and `*.md` (excluding `GLOSSARY.md`, which `lint/rules/context-terms.js` reads) stay outside `code`, so doc/scratch commits keep code checks, `canaries`, `web`, `tests:full`, and `sim:full` cached while still running `format` on real doc edits.
- `tests:scoped` and `sim:scoped` can only satisfy Tier 1 (`pnpm check`), never Tier 2/3 (`--all` / `--merge` / `pre-push`). Pass `--no-cache` to bypass cache reads.
- `scripts/artifact-freshness.ts` accepts `codeHash` alongside `headSha` so post-verification doc commits do not falsely mark artifacts stale.
