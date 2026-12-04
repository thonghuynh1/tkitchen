# The pre-commit hook formats and checks

## Context

An agent that runs fix and format commands by hand spends turns on them, runs them on files it didn't change, and forgets them half the time.

## Decision

Lefthook's pre-commit hook (`lefthook.yml`) refuses a partially staged file, formats the staged files with `oxfmt --write` and restages them, then runs the lint ratchet on staged code, `tsc` and dependency-cruiser in parallel, skipping both when only prose (`.md`, `.mdx`, `.txt`) is staged. Dependency-cruiser cruises only the staged sources and what they import, because every seam rule judges an import from the importing file; it cruises everything, cached, when a file is deleted or renamed or `package.json`, a tsconfig or its config is staged. Formatting is the only job that writes, so the checks after it can share one parallel group. Each job prints only when it fails. Contributors commit and fix by hand only what the hook prints.

## Consequences

A passing commit is linted, formatted, type-checked and seam-checked. `pnpm check` adds knip, the canaries, the module structure check, tests, simulations, and the web build. The hook stays fast because it reads only what is staged: the ratchet lints only staged files, so a lint error that a change causes in a file it didn't stage reaches `pnpm check`, not the hook.
