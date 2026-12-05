---
name: add-dst
description: Add a Hegel simulation in sim/ to check a sequence of operations against invariants and an independent model.
---

# Add a deterministic simulation

1. Add `sim/<topic>.sim.ts`. Import the module through `../modules/<name>/index.ts` (or `adapters.ts`) and the simulation helpers through `./dst/index.ts`. Start with [cards-hegel.sim.ts](../../sim/cards-hegel.sim.ts).
2. Give the `DstMachine` a fresh implementation and independent model in `initial`. Its `name` keys saved failures, so choose a name unique in the repository. Use `createVirtualClock` for time and `maybeFail`, `pickDelayMs` and `pickDeliveryIndex` for faults (the last takes a positive length). Don't read wall time, use ambient randomness or share mutable state across cases.
3. Name the rules after domain actions. Draw IDs and inputs with `tc.draw(gs.…, "name")` so Hegel can replay and shrink them. Use a small ID space to hit duplicates, stale IDs and missing IDs. `Pool` can also reuse earlier draws; initialize it with `new Pool(tc.clone())` inside a case. Put `tc.assume` before any mutations. Don't reject an input whose refusal is part of the behaviour being tested.
4. Give each invariant an `armed` predicate, a `holds` predicate and a sentence in `says`. Add an `armedFloors` entry for each condition the simulation must exercise. Check the observed implementation against the model, including refusal codes. A floor is counted over the sweep, not per case.
5. In an async Vitest `it`, await `runDstAsync(machine)` for both synchronous and asynchronous rules. Keep one machine per test. Run `pnpm test:sim`; run `pnpm test:sim:deep` for more cases. Temporarily plant a feature bug to show that Hegel finds and shrinks it, then revert the bug and rerun. Commit through the hook, then run `pnpm check`.
6. To compare with a design model, match its action names and supply `projectState` with its state keys. Return fresh JSON-serializable snapshots. Set `DST_TRACE_OUT` in your shell, then run `pnpm test:sim <file> -t <test>` so just one test emits a trace. Run `node <hackathon-grill-me>/dist/formal/cli.js <model.mjs> --trace <file>` on the resulting JSONL.

`hegel.toml` defaults to `fast`. Set `HEGEL_DEFAULT_PROFILE` to `deep` in the shell for a direct deep Vitest run, or use `pnpm check --all` for the full check with a deep sim. Set `HEGEL_DATABASE` to `disabled` if you don't want Hegel to reuse or save failing cases.
