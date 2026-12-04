# Per-card `@waiter` Work DAG (Intent & Plan)

> Moved onto the waiter-board map (2026-12-04): [A card shows its Work DAG](wayfinder/06-card-shows-its-work-dag.md) (slices 1–3 below) and [Who writes a card's Work DAG](wayfinder/07-who-writes-the-work-dag.md) (slice 4). Decisions are made there and recorded in [ledger.md](ledger.md); this file stays as the source sketch.

## Intent

Keep the waiter board Kanban (`Todo / Doing / Done`) uncluttered so each card owns one feature conversation. When a member chats in a card thread and pings `@waiter`, the waiter bot (or `tstack` workers behind it) plans and executes the work as a small acyclic DAG (typically 5 to 15 tasks across 2 to 4 waves). Instead of dumping noisy step-by-step logs into chat, the card opens a live 3-pane workspace (**Variant B** from the UI prototype) where you chat on the left, watch the wave DAG and dependency cones in the center, and track `Active / Verifying / Ready / Waiting / Done` in a right-hand Live Queue.

## Prototype reference

- Branch: `prototype/work-dag` (commit `59b5664`, throwaway UI reference only, not for merge)
- Run locally: `git checkout prototype/work-dag && npx vite --host 127.0.0.1 --port 5202`, then open `http://127.0.0.1:5202/prototype/work-dag?variant=B`
- Winning layout: **Variant B (Wide Split: Chat + Live Work DAG + Live Queue)**
  - Left pane: existing card chat thread (`CardChatPanel` messages + `@waiter` composer + clickable task ID badges on bot replies).
  - Center pane: wave-grouped SVG Work DAG (`W0`, `W1`, `W2`) with hover/click upstream (emerald) and downstream (blue) dependency cone highlighting.
  - Right pane: run progress bar, focused task detail card (summary + files touched), and Live Queue grouped by `Active Now`, `Verifying`, `Ready Next`, `Waiting`, and `Completed`.
  - Kanban `CardItem`: compact live progress pill (for example `3/9 done · 2 live`) shown only on cards with an active run.

## Proposed data shape (`modules/work-dag/`)

Keep `modules/cards/` untouched (`Todo / Doing / Done` stays human-driven per D5). Add one sibling module `modules/work-dag/` following `docs/MODULES.md`:

- `WorkRun`: `{ id: WorkRunId, cardId: CardId, triggerId: string | null, status: "running" | "done" | "failed", createdAt, updatedAt }`
- `WorkTask`: `{ id: WorkTaskId, runId: WorkRunId, wave: string, waveTitle: string, title: string, status: "waiting" | "ready" | "active" | "verifying" | "done" | "blocked", owner: string | null, dependsOn: readonly WorkTaskId[], files: readonly string[], summary: string }`
- Invariants enforced in `modules/work-dag/lib/service.ts`:
  - Reject any `dependsOn` edge that creates a cycle (DFS/Kahn check on write).
  - Auto-promote `waiting -> ready` whenever all upstream `dependsOn` tasks reach `done`.
- Persistence: two tables (`card_work_runs`, `card_work_tasks`) in `~/.tkitchen/board.db` beside `cards` and `chat`.

## Live delivery (`modules/live/` + `modules/board-http/`)

- Add one frame kind `work_dag_updated` to `modules/live/` pushed over the existing per-user `GET /v1/stream` SSE connection to members of that card.
- Add read route `GET /v1/cards/:cardId/work-dag` and owner/bot write routes (`PUT /v1/cards/:cardId/work-dag` for publishing a plan, `PATCH /v1/cards/:cardId/work-dag/tasks/:taskId` for status/owner updates) in `modules/board-http/`.

## Implementation slices

1. **Slice 1 — `modules/work-dag/` domain and SQLite store.** Branded IDs, cycle guard, readiness promotion, `board.db` tables, and unit tests.
2. **Slice 2 — HTTP routes and SSE push.** Wire `board-http` read/write routes and `live` `work_dag_updated` frames, with membership and revocation checks matching `cards` and `chat`.
3. **Slice 3 — Variant B UI in `src/`.** Add the 3-pane card workspace (Chat + SVG Work DAG + Live Queue) when a card has a `WorkRun`, plus the compact progress pill on `CardItem`.
4. **Slice 4 — `@waiter` / `tstack` producer hook.** Have the waiter station publish its initial plan and task transitions into `modules/work-dag/` and post short milestone replies linking `taskId` into the card chat.

## Open questions to grill before Slice 1

- Can a card have multiple sequential `@waiter` runs (history of runs) or one active run replaced on the next `@waiter` ping?
- What auth token does the local `@waiter` / `tstack` station use to write task updates (local-only socket/secret vs host-owner session)?
- Should clicking a task node in the DAG also open its diff or link to `code-viewer` when a repo path is known?
