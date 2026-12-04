# Lint rule tests share one process

## Context

The lint rule tests in `lint/tests/` use Oxlint's `RuleTester`. On its first parse it reserves a 6 GiB `ArrayBuffer`, and Windows commits that memory up front. Vitest ran each test file in its own worker, up to four at once, so the rule tests could commit 24 GiB at the same moment as the browser and process tests. When the commit total reached the limit, Windows grew the paging file and refused allocations while it did (System event 26). The tests step then failed with `RangeError: Array buffer allocation failed`, and other tests timed out. A rerun passed.

## Decision

`vitest.config.ts` splits the suite into two projects. `lint` runs `lint/tests/**/*.test.js` in one worker without isolation, so the buffer is reserved once and reused by every rule test. `app` runs everything else as before. Vitest runs projects with different worker counts as separate groups, so `lint` runs first and `app` starts after it. `vitest.sim.config.ts` builds on the shared settings, not on the projects.

## Consequences

The rule tests run one file at a time. They take under a second together, so the gate is no slower. A rule test can no longer rely on a fresh module state per file.
