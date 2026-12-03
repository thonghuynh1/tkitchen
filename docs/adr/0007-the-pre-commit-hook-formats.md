# The pre-commit hook formats and checks

## Context

An agent that runs fix and format commands by hand spends turns on them, runs them on files it didn't change, and forgets them half the time.

## Decision

Lefthook's pre-commit hook (`lefthook.yml`) refuses a partially staged file, then runs the whole-repo lint ratchet if code is staged, formats the staged files with `oxfmt --write` and restages them, then runs `tsc` and dependency-cruiser in parallel. Each job prints only when it fails. Contributors commit and fix by hand only what the hook prints.

## Consequences

A passing commit is linted, formatted, type-checked and seam-checked. `pnpm check` adds knip, the canaries, the module structure check, tests, simulations, and the web build.
