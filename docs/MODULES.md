# Modules

tkitchen's code lives in vertical modules under `modules/<module>/`. Each module owns one part of the kitchen: its contracts, its pure logic, its Node code and its unit tests. The waiter board grows here too, as more modules. `src/` is reserved for the board's web app. Why this shape: [ADR 0001](adr/0001-vertical-modules.md) and [ADR 0003](adr/0003-src-is-the-web-app.md).

## Layout

```
modules/<module>/
├── index.ts        pure entry: contracts and pure operations; any code may import it
├── adapters.ts     Node entry: the implementations of the contracts
├── lib/            pure internals; lib/contract.ts holds the module's contracts
├── lib/adapters/   the only internals that touch node:*, the file system, processes or the clock
└── tests/          the module's unit tests
modules/cli/        the composition root as a module: lib/parse.ts reads the words,
                    lib/adapters/run.ts wires adapters to contracts, lib/adapters/main.ts runs it
index.ts            package entry: re-exports module entries only
src/                the waiter board web app (Vite entry index.html at the root; src/main.tsx)
sim/                the Round simulation: doubles, oracles and scenarios over the module entries
fixtures/           what tests share outside any module (the fake gh)
scripts/            the checkers; scripts/tests/ holds their suites and fixtures
```

Modules today: platform (Clock, Scheduler, Random, Ids, machine name, kitchen home), triggers (Trigger, Thread, Disposition, the kitchen store), branches (watched branches, Base resolution), notices, rounds (Round, serve loop), export, git, forge, config, lock, board-http (the board's HTTP server on `node:http`: the built page, `/v1/health`, the sign-in routes `/v1/auth/*` and `/v1/me`, and the card/invite routes `/v1/cards*` and `/v1/invites/*`; plus `startTkServer`, a separate loopback-only listener (`127.0.0.1`, any free port) for `/v1/tk/plans/:planId/...` that run tokens use, never mounted on the board server), identities (GitHub sign-in: users, sessions, the host owner, in `board.db`), waiter (the Waiter mailbox contracts, the Waiter ping and its deliverer), judge (the card's judge: hold, sessions, moves, the router, and the Pi runner behind `JudgeRunner`), cards (board cards, `todo`/`doing`/`done` columns, per-card membership, multi-use invites, Close sharing, and soft-delete archive, in `board.db`), plans (a Board card's plan and its saved revisions, and its Work requests and Work runs, in `kitchen.db`), dispatcher (the Dispatcher Station: rounds over Work requests behind the `RunLauncher` port, the visible `pwsh` and interactive `pi` launcher, and the `"run finished"` Trigger), router (the Plan router Station: `PlanRouter` advancing mechanical `nextActions` with zero judge calls, posting idempotent short Waiter status notes on clean runs, and handing failures, concerns, findings, or new open questions to `JudgeRouter`), cli (the words on the command line, including the `plan`, `question`, `work` and `step` verbs that talk to the run-token listener, and the wiring that runs them), testing (the process helpers module tests share; test code only, and the root `index.ts` does not export it).

## Rules

- **Entries only.** Code outside a module reaches it through `index.ts` or `adapters.ts`, never through `lib/` or `tests/`. A module's own tests use its entries too.
- **Pure lib.** A module's `lib/` outside `lib/adapters/` imports no Node built-in except `node:crypto` (deterministic hashing), and never imports `lib/adapters/` or any `adapters.ts`. It reaches the outside world through contracts that the cli module fills with adapters. This keeps the logic runnable in the sim.
- **Pure index.** `index.ts` exports nothing from `lib/adapters/`. Node code goes behind `adapters.ts`, so importing a module's contracts never loads `node:sqlite` or a child process.
- **No clock or randomness outside adapters.** Outside `lib/adapters/`, code does not call `Date.now()`, `new Date()` with no arguments, `setTimeout`, `setInterval`, `Math.random()` or `randomUUID()`; it uses the Clock, Scheduler, Random and Ids contracts from platform. Browser code under `src/` follows the same rule; its only exemption is `src/lib/adapters/` (ids and timers in `browser-env.ts`), plus its `*.test.*` files.
- **800 lines per file** under `modules/`. Split an over-budget file along its seams.
- **No cycles, no undeclared or unresolvable imports.**
- **Tests live in tests folders.** A module's tests sit in its `tests/`, the browser tests in `src/tests/`, the checker suites in `scripts/tests/`, the deploy test beside the installer in `deploy/`; simulation files sit in `sim/`. Production code never imports the testing module.
- **Browser code stays out of Node.** Nothing outside `src/` imports it. Files under `src/` and any module `web.ts` import no Node built-in. Web code reaches a module only through its `web.ts`, never its `index.ts` or `adapters.ts`. `@radix-ui/*` is imported only from `src/components/ui/` (the shadcn components).

## Checks

Run `pnpm check` from the repo root. To run just one step, use `pnpm check --job=<step>`.

| Step        | Enforces                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `lint`      | Type-aware Oxlint (`oxlint-tsgolint`), with `lint/baseline.json` tracking existing diagnostics per file and rule. |
| `types`     | TypeScript 7 checks the Node and browser projects (`tsconfig.json` and `src/tsconfig.json`).                      |
| `seams`     | Dependency-cruiser (`.dependency-cruiser.mjs`) enforces module boundaries, purity and import rules.               |
| `structure` | `scripts/check-module-structure.mjs` checks clock/random use and the 800-line budget.                             |
| `knip`      | Finds unused production files, dependencies and internal exports; module entry files are intentional surfaces.    |
| `format`    | Oxfmt checks the repository (120 columns, two spaces, no import sorting).                                         |
| `canaries`  | Runs the guards against planted violations in `lint/canary/`. The normal checks skip these fixtures.              |
| `tests`     | Vitest runs unit, integration, checker and local lint rule tests with coverage.                                   |
| `sim`       | Vitest runs the deterministic simulations.                                                                        |
| `web`       | Vite builds the browser app into `dist/web`.                                                                      |

The pre-commit hook refuses partially staged files, formats staged files, then checks staged code against the lint ratchet and checks types and seams. `pnpm lint:raw` lists individual lint diagnostics; `pnpm lint:baseline` regenerates the counts. Don’t raise them to make the check pass. See [lint opt-outs](lint-opt-outs.md) for the reasons behind the lint configuration.

`local/context-terms` applies the [domain glossary](../CONTEXT.md) in code. When a declaration uses an `_Avoid_` word or phrase, the rule reports the preferred domain term. It lives in `lint/rules/context-terms.js` and has a rule test and canary.

## Adding a module

Create `modules/<name>/` with `lib/contract.ts`, `lib/`, `index.ts`, and `adapters.ts` plus `lib/adapters/` if it needs Node. Export it from the root `index.ts`. Wire its adapters in `modules/cli/lib/adapters/run.ts`. Put its unit tests in its own `tests/`. Add a term to `CONTEXT.md` when it names a new concept.
