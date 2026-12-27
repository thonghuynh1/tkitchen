# Lint opt-outs

Every Oxlint category is `"error"` in `.oxlintrc.json` ([ADR 0006](adr/0006-every-lint-category-is-an-error.md)). A rule is off or loosened only for a contradiction (two rules that can't both pass), a rule that fights the module layout, or a false positive on a tool's documented API. A rule that is only harsh stays on. This file lists every opt-out with its reason. A commit that turns a rule off or loosens it adds its entry here, in the same commit.

## Off everywhere

- `import/no-named-export`, `import/prefer-default-export`: contradict `import/no-default-export`. Entry points use named exports.
- `import/group-exports`: one export statement per file leaves no place for a JSDoc block on each exported function.
- `import/no-relative-parent-imports`: `tests/` and `lib/` reach their module's entry point through `../`. dependency-cruiser owns import shape.
- `sort-imports`: `local/sort-imports` checks the same order and also fixes it, which the native rule can't. Oxfmt's `sortImports` stays off too, since the two would undo each other.
- `vitest/no-importing-vitest-globals`: contradicts `vitest/prefer-importing-vitest-globals`.
- `vitest/require-top-level-describe`: contradicts the `describe` ban (`vitest/max-nested-describe` at `max: 0`).
- `vitest/prefer-to-be-truthy`, `vitest/prefer-to-be-falsy`: contradict `vitest/prefer-strict-boolean-matchers`, which stays because it fails on a value that is only truthy.
- `jsdoc/require-param-type`, `jsdoc/require-property-type`, `jsdoc/require-returns-type`: types live in TypeScript.
- `no-undef`, `no-redeclare`: `tsc` checks both, and `no-redeclare` fires on a value and a type sharing a name.
- `oxc/no-async-await`: a function returning a Promise fails `typescript/promise-function-async` unless it is `async`, and a `.then` chain fails `promise/prefer-await-to-then`.
- `oxc/no-rest-spread-properties`: copying an object with one field changed is either `{ ...object, field }`, which it bans, or `Object.assign({}, object, { field })`, which `prefer-object-spread` bans.
- `unicorn/no-null`: platform APIs return `null` (`RegExp.prototype.exec`, `JSON.parse`, ESTree's absent nodes), and checking for it needs the literal. Code that means "nothing here" still uses `undefined`.

## Loosened everywhere

- `require-await` and `typescript/require-await`: they contradict `typescript/promise-function-async`. A synchronous implementation of an async interface (`createMemoryTaskStore`) must be `async` by one and must contain an `await` by the other; the third way, `return Promise.resolve(value)`, is refused by `unicorn/no-useless-promise-resolve-reject`.

- `typescript/prefer-readonly-parameter-types`, with `treatMethodsAsReadonly: true`: without it a branded primitive (`number & { readonly [brand]: "TaskId" }`) counts as mutable because `number` has methods, so no function could take a branded ID. Data fields must still be `readonly`.

## Off in some files

- `local/no-builtin-module-loophole` is off in every file where `import/no-nodejs-modules` is off: both rules guard the same thing, and those files may load Node built-ins.

- `modules/plans/lib/adapters/*.ts`, the plan store's SQLite edge:
  - `import/no-nodejs-modules`: the store's job is `node:sqlite`, plus `node:fs` and `node:path` to create the folder of `kitchen.db`.
  - `node/no-sync`: `node:sqlite` is a synchronous API, and the store's write transactions rely on it (one locked transaction per command). `mkdirSync` runs once in the constructor, before the first read.
- `modules/plans/lib/revisions.ts`, `modules/router/lib/routing.ts`, `modules/judge/lib/plan-outbox.ts`:
  - `import/no-nodejs-modules` and `local/no-builtin-module-loophole`: each derives a stable ID from the SHA-256 of its input (`createHash` from `node:crypto`): a revision's identity, a router work ID, a judge work ID. Web Crypto is async and would make these pure functions async; the hash does no I/O.
- `modules/board-http/lib/adapters/server.ts`, the board’s HTTP platform edge:
  - `import/no-nodejs-modules`: the server is the one file whose job is `node:http`.
  - `typescript/prefer-readonly-parameter-types`: `IncomingMessage` and `ServerResponse` are mutable by design and the handler can't change that.
  - `promise/prefer-await-to-then`: Node's request callback must return nothing, and `no-void`, `no-floating-promises`, `no-misused-promises` and `strict-void-return` refuse every other way to start async work from it. `.catch` is the one left.
- `modules/board-http/lib/adapters/tk-http.ts`, `tk-server.ts` and `tk-session-upload.ts`, the loopback internal listener for run tokens (same platform edge as `server.ts`):
  - `import/no-nodejs-modules`: these files exist to speak `node:http` (plus `node:events` to await the socket and `node:zlib`/`node:util` to validate gzip session uploads).
  - `typescript/prefer-readonly-parameter-types`: `IncomingMessage`, `ServerResponse` and `Server` are mutable by design.
  - `promise/prefer-await-to-then` and `promise/prefer-await-to-callbacks`, in `tk-server.ts` only: the request callback must return nothing, so `.catch` is the one way to start async work from it (see `server.ts`).
- `modules/cli/lib/adapters/tk-client.ts` and `session-file.ts`, the CLI edge for run-token verbs:
  - `import/no-nodejs-modules`: `plan save --file` reads the plan draft from the path the person names, and `work finish` discovers and gzips the Pi session file from `TK_SESSION_DIR`, so these adapters need `node:fs/promises`, `node:path`, `node:util` and `node:zlib`.
- `modules/triggers/lib/adapters/store-upgrade.ts`, the kitchen store's open-and-upgrade edge:
  - `import/no-nodejs-modules` and `node/no-sync`: it creates the store's folder (`node:fs`, `node:path`) and opens `node:sqlite` synchronously, as `KitchenStore`'s constructor must return a ready store.
- `modules/dispatcher/lib/adapters/*.ts`, the Dispatcher's process edge:
  - `import/no-nodejs-modules`: `local-terminal-pi.ts` exists to start and probe an OS process (`node:child_process`, `node:events`, `node:fs/promises`, `node:path`), and `run-mint.ts` draws the run id and token from `node:crypto` randomness, which the pure `lib/` may not.

- `typescript/prefer-readonly-parameter-types`, in `src/**` ([ADR 0003](adr/0003-src-is-the-web-app.md)): React's DOM props (`ComponentProps<"div">`), its events and clsx's `ClassValue` are mutable types the code can't change, so every component and `cn` would fail. Our own props types still declare `readonly` fields.

- `typescript/no-unsafe-*` and `typescript/strict-boolean-expressions`, in `lint/**/*.js`, `*.mjs`, and `fabric/**/*.{js,mjs}`: they are untyped JavaScript (Oxlint's JS plugin API, dependency-cruiser's config, and raw Cloudflare Worker modules loaded directly by `workerd` / `worker_loaders`), so every value is `any` and these rules flag every line.
- `import/no-nodejs-modules`, `no-console`, `node/no-sync`, `node/no-top-level-await`, in `scripts/`, `lint/`, `*.mjs`, `fabric/scripts/*.mjs`, `vitest.config.ts`, `vitest.sim.config.ts` and `vite.config.ts`: they are Node tooling run from the hook, CI, and local Fabric dev/verify flows. A script prints a report, spawns tools and reads files synchronously at the top level, and Oxlint calls a JS plugin's visitors synchronously.
- `import/no-default-export`, in `vitest.config.ts`, `vite.config.ts`, `vitest.sim.config.ts`, `.dependency-cruiser.mjs`, `.dependency-cruiser.aliases.mjs`, `lint/**/*.js`, and `fabric/src/boot.js`: Vitest, Vite, dependency-cruiser, Oxlint, and Cloudflare Workers read their entry point from the default export.
- `vitest/require-hook`, outside `*.test.*` files: it flags every top-level statement, which is a false positive in a program entry (`src/main.tsx` included), a script or a lint rule. In tests it stays on, allowing only `ruleTester.run`.

## On in some files

- `no-restricted-globals` (global `fetch`) applies to pure module code only. Adapter entries and implementations own platform I/O; module tests and shared test helpers may exercise it. See [ADR 0001](adr/0001-vertical-modules.md).
- `local/no-pass-through`, in `modules/*/index.ts`: an entry point that only forwards another module is an extra hop with no behaviour. Elsewhere a file of re-exports is not an entry point.
