---
name: verify-waiter-board-formal
description: Re-run the waiter board's formal checks (TS design model, seeded DST sweep, model-to-code trace conformance, and the guard-break probe) whenever code under modules/identities, modules/cards, modules/chat, modules/live, modules/board-http or sim/ changes.
---

# Verify the waiter board formally

Promoted from Slice 1 indicate (2026-12-01, `f0d0db5`). Model: `.scratch/waiter-board/model/model.mjs` (INV-001..INV-004, PRG-001); mutants: `.scratch/waiter-board/model/mutants.mjs`. Formal CLI: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js`.

## Invariants and their harm

- **INV-001**: only the host owner creates cards; non-members never hold an open live stream for a card. Harm: a stranger reads private chat.
- **INV-002**: a removed member never rejoins with an invite link created before or at their removal. Harm: a kicked person comes back.
- **INV-003**: a non-member never receives messages posted after removal, by SSE or catch-up. Harm: private chat leaks.
- **INV-004**: an archived card has no active invite, no non-owner members, no open streams. Harm: a deleted card stays reachable.
- **PRG-001**: an active member who missed messages during a disconnect can always catch up.

## Run (from the repo root)

1. Model: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/model.mjs` → 370 states, all properties pass; mutants 5/5 killed.
2. Sweep: `DST_SEEDS=2000 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts` → `violations=0`, every coverage counter > 0.
3. Replay: `DST_SEED=42` twice → identical trace (`traceHash`).
4. Trace conformance, per seed in 1, 7, 42, 1234, 99999: `DST_SEED=<n> DST_TRACE_OUT=<dir>/trace-<n>.jsonl npx vitest run --config vitest.sim.config.ts sim/board.sim.ts`, then `cli.js .scratch/waiter-board/model/model.mjs --trace <dir>/trace-<n>.jsonl` → exit 0.
5. Guard breaks: `bash .scratch/waiter-board/evidence/slice-1-probes/gate-catches-guard-breaks.sh` → baseline passes and every patch `CAUGHT`.

## Verdicts

Steps 1–4 all pass → `hard_pass`; record seeds, steps and bounds. Any failing seed or trace mismatch → `hard_fail` with `DST_SEED=<n> npx vitest run --config vitest.sim.config.ts sim/board.sim.ts` as the replay. Never weaken an invariant, the fault matrix, the coverage assertion, or the model to pass.

## Limits

- Model bounds: one card, two members, two messages, two invite versions; progress is reachability, not fairness.
- The DST drives in-memory doubles and calls hub revocation itself: it does not exercise SQLite or HTTP route wiring (FB-3). Step 5 and the CLI journey (`verify-tkitchen`, `features/waiter-board.md`) cover those layers.
- At `f0d0db5`, `DST_SEEDS=50` fails its own `serverRestartCatchUp` coverage assertion (FB-3); use 200+ seeds.

## Coverage record

Synced at `f0d0db5`: `modules/{identities,cards,chat,live,board-http}/lib/**`, `sim/board.sim.ts`, `sim/runner/board-runner.ts`, `sim/doubles/sim-board-stores.ts`, `sim/oracles/board-invariants.ts`. Rerun this skill when any of them changes.
