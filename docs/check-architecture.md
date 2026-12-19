# Check and test architecture

This repository separates fast task verification from full merge verification.

## Two gates with two jobs

`pnpm check` is the fast task gate:

- Static checks (`lint`, `types`, `seams`, `structure`, `knip`, `format`, `canaries`, and `web`) run in parallel using local binaries from `node_modules/.bin`.
- Unit tests run through `scripts/test-changed.ts` without V8 `--coverage`, selecting only tests affected by changed files.
- Deterministic simulation tests run through `scripts/sim-changed.ts` with the fast Hegel profile.

`pnpm check --all` is the full merge gate. It runs the full unit suite with V8 `--coverage` and full deterministic simulation tests with the deep Hegel profile. The `pre-push` hook on `main` enforces a full simulation pass before push.

## Why `.tstack/checks.json` runs one command

`tstack`'s check-gate runs every command in `required` plus a test runner when `tests.required` is `true`. Because `pnpm check` already runs the test suite, `.tstack/checks.json` lists `pnpm check` in `required` and sets `tests.required` to `false`. Commit changes before running `worker.ts run-check` so the check proof matches the committed `HEAD`.

## Why `modules/testing` must stay pure

`vitest related` walks file-to-file imports. If `modules/testing/index.ts` re-exports domain fixtures alongside generic test helpers, every test that imports a generic helper becomes coupled to every domain module behind those fixtures.

Two `dependency-cruiser` rules in `.dependency-cruiser.mjs` enforce this structurally:

- `testing-is-pure` forbids `modules/testing/` from importing any other module under `modules/`.
- `testing-entry-only-from-tests` restricts `modules/<name>/testing.ts` so only `tests/` folders and sibling `testing.ts` files can import module-owned fakes.

## Change scoping and separate SHA stamps

Both `scripts/test-changed.ts` and `scripts/sim-changed.ts` check configuration and shared test inputs first, ignore `.scratch/`, `.verification-evidence/`, `docs/`, and non-code files second (including deletions and renames), and escalate deleted or renamed code files third.

Pass stamps under `node_modules/.cache/` stay separate:

- `sim-pass-sha` and `test-pass-sha` record full-suite passes and narrow the diff base on long-lived feature branches.
- `sim-changed-pass-sha` and `test-changed-pass-sha` record clean-HEAD scoped passes so repeated checks on an unchanged commit skip without re-running Vitest, while never weakening the `main` `pre-push` hook.
