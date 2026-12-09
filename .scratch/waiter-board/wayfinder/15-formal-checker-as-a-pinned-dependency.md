# The formal checker is a pinned dependency

Type: grilling
Status: open
Blocked by: none

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Raised 2026-12-10 in the slice 5 retro ([journal](../journal.md#slice-5--plans-move-by-themselves)); user picked option (a): "go with a".

## Question

How does every machine run the same formal checker (`cli.js` from `precio-hackathon/hackathon-grill-me`, package `engineering-skills`) without a hard-coded path, so `pnpm run check` can run the model and trace checks?

- **Today:** `.verification-skills/verify-waiter-board-formal/SKILL.md` names `C:/Hackathon/hackathon-grill-me/dist/formal/cli.js` and `F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js`. On the wrong machine the path is missing and the agent searches the disk (one search timed out at 120 s in the slice 5 re-verify). Trace conformance runs only by hand, so slice 5's FB-3 broke the seed-1234 trace without any gate noticing (FB-14).
- **Option (a), picked:** add the checker as a devDependency pinned to a commit (`"engineering-skills": "github:precio-hackathon/hackathon-grill-me#<commit>"`), add a `pnpm formal` script, and point the formal skill at it. `pnpm install --frozen-lockfile` (README) gives every machine the same version; a `--prod` deploy skips it, which the board does not need at runtime.
- **Open:**
  - Build (checked 2026-12-10): `dist/` is gitignored and the repo has no `prepare` script, so a git install gets no `cli.js`. Adding `"prepare": "tsc"` would make every install also pull the package's MCP dependencies (`onnxruntime-node`, `@playwright/mcp`, the TypeScript build) and need a pnpm 10 build allowance. `src/formal/` itself needs only Node built-ins and `es-module-lexer`. Lead: split `formal/` into its own small package and publish it built (registry tarball, `dist` inside the tarball, not in git), and tkitchen pins that.
  - Does every machine (second laptop, later CI) have read access to the repo? The token broker is [13](13-docker-worker-and-token-broker.md).
  - Which checks join `pnpm run check`: models and mutants only, or also trace conformance for seeds 1, 7, 11, 42, 1234 (about 20 s per model)? Into `sim:changed` by changed paths, or always?
  - Does the checker pull in dependencies of its own that fight tkitchen's pinned versions?

## Slice when resolved

On a fresh clone, `pnpm install --frozen-lockfile` then `pnpm formal .scratch/waiter-board/model/plans-move.mjs` passes with no path set, the formal skill names no machine path, and `pnpm run check` fails when a code change breaks a model trace (replay: revert D79's model change, check goes red).
