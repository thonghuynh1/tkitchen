# Browser tests run alone

## Context

`modules/board-http/tests/web-e2e.test.ts` drives the board in a real headless browser. It is the slowest test file (about 67 s) and failed in about 6 of 10 full runs, each time on a wall-clock wait: the browser's DevTools URL, a page text, or a test timeout. It ran in parallel with the CLI and git suites, which spawn git and node processes. Raising its deadlines had not helped (see `c0b19fe`, `3cc5496` and `a339a5e`).

## Decision

`vitest.config.ts` puts the file in its own `browser` project with one worker and `sequence.groupOrder: 2`, so it starts after the `app` project has finished and has the machine to itself. It still runs on every `pnpm test` and `pnpm run check`, with coverage.

## Consequences

The gate runs the browser tests one after another, after everything else, which adds their full duration to the tests step. A new browser test file must be added to `BROWSER_TESTS`, or it will run in parallel with the rest again.
