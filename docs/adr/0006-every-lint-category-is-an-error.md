# Every lint category is an error

## Context

A lint rule that only warns is ignored, by people and by agents. Picking rules one by one leaves gaps nobody chose.

## Decision

Oxlint runs every category (`correctness`, `suspicious`, `pedantic`, `perf`, `style`, `restriction`, `nursery`) at `"error"`, type-aware, with every plugin for the stack. A rule is turned off only for a contradiction, a rule that fights the module layout, or a false positive, and each opt-out is listed with its reason in [docs/lint-opt-outs.md](../lint-opt-outs.md). Inline disables pass only when `lint/allowed-directives.json` lists them with a reason (`local/allowed-directives`). Oxfmt handles formatting separately from Oxlint.

Project rules live in `lint/rules/` as an Oxlint JS plugin, each with its tests in `lint/tests/`.

## Consequences

The template starts at zero violations and new code must keep it there. Some rules are harsh (`no-magic-numbers`, `no-ternary`, `func-style`); they stay on. A repository adopted with existing violations uses the tstack lint ratchet (`scripts/lint-ratchet.ts` and `lint/baseline.json`).
