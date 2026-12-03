# Every guard has a canary

## Context

A guard can stop working without anyone noticing: a rule renamed upstream, a glob that no longer matches, an override that turns it off. The check stays green because nothing is checked.

## Decision

`lint/canary/` holds one planted violation per guard: each local rule in `lint/rules/`, the native rules the template depends on, a `tsconfig.json` strictness flag and the seam rules. `pnpm canaries` (a step of `pnpm check`) runs each tool on its canaries and fails when a guard doesn't report its own canary. The real lint, type, seam, knip and format runs skip `lint/canary/`.

## Consequences

Turning a guard off fails the check until its canary goes too, which makes the change visible in review. A new local rule needs a canary file named after it.
