# tkitchen

tkitchen (the kitchen, named to sit beside tstack) takes orders (Triggers) from many places (git, the forge, tstack, people in a shared workspace), routes each one to the stations that handle it, and records what each station did. It sits under the durable Pi described in the vault note "Durable Pi orchestrating every branch" (working name there: the yard).

The kitchen's part of that plan is in `.scratch/tkitchen-v1/plan.md`; read it before designing or building anything here.

tkitchen also hosts the waiter board (`.scratch/waiter-board/map.md`): a local kanban where each card is a chat thread and `@waiter` becomes one Trigger. It grows as more modules under `modules/`.

## Code layout and checks

Read `docs/MODULES.md` before adding or moving code: the module layout, its rules, and the checks that enforce them. Reviews also apply `CODING_STANDARDS.md`. `npm run verify` runs every check and must pass before each commit. Lefthook (`lefthook.yml`) runs the static checks on commit and `npm run verify` on push; never bypass it with `--no-verify`. Never loosen a check to make it pass: a change that `npm run lint:guard` flags needs the user's approval first, recorded as a `Lint-approved-by: <name>` trailer on that commit.

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo: `CONTEXT.md` at root + `docs/adr/`. See `docs/agents/domain.md`.

## UI

- Components: use UI SDK (shadcn / Vercel Labs, `ui-sdk.dev`) for any UI that
  needs components: apps, prototypes, artifacts, HTML pages. Don't hand-roll
  what it ships or add another component library unless I ask. This is my
  standing OK for the `@ui-sdk/*` packages.
  - A repo that already has a component library (shadcn/ui, Radix, Base UI)
    keeps it. Add UI SDK only for components it lacks; never migrate without
    my OK.
  - It is a beta. Pin one exact version for every `@ui-sdk/*` package, and
    build from the docs shipped with that version, not memory.
  - Theme by pointing the `--ui-*` tokens at the host's theme tokens (the
    app's theme, or the thread's variables for a page shown inline in T3
    Code) and styling the `data-slot` selectors. Don't build a second token
    set.

- With a build step (React / Next.js): `@ui-sdk/react` and `@ui-sdk/core`, at
  the newest version the release-age gate allows. Read
  `node_modules/@ui-sdk/react/docs/llms.txt` first. Skip
  `@ui-sdk/core/web.css` in a repo that has shadcn/ui; it restyles shadcn's
  own parts.

- Without a build step (prototypes, artifacts, HTML pages): `@ui-sdk/web`
  from jsDelivr.
  - Get the version from
    `https://data.jsdelivr.com/v1/packages/npm/@ui-sdk/web/resolved?specifier=latest`.
    Everything else is under `https://cdn.jsdelivr.net/npm/@ui-sdk/web@<version>/`.
  - Read `docs/components.md` there before building (`docs/llms.txt` if it is
    missing). It says how to load `browser/web.js` and `browser/web.css`.
    Read `docs/components/<name>.md` only for a component's examples.
  - claude.ai artifacts block outside stylesheets: publish `web.css` as one
    of the artifact's own files, or inline it when the artifact must be one
    file. If a publish rejects the version as too new, use the newest one it
    accepts and tell me.
  - Components load when their tag first appears. Wait for that before
    checking a page by screenshot.
