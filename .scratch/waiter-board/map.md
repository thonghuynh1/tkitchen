# Waiter board

## Destination

A local-hosted kanban board, run on whichever machine hosts it and exposed at a URL while it runs, where each card is a Slack-style thread: people sign in with GitHub, the owner invites others by link and can remove them, members chat live, and a message with `@waiter` becomes one tkitchen Trigger in the host's own tkitchen, where a bot on that host reads the thread and replies in it. The way is clear when every ticket below is resolved and cut.

## Notes

- Grill ledger: [ledger.md](ledger.md) (decisions D1–D30); evidence: [grounding.md](grounding.md). Verification profile: model+dst.
- Built inside tkitchen (D11). The restructure that comes first: [kitchen-modules plan](../kitchen-modules/overview.md). Its skeleton is live (phases 1 to 10, 2026-11-26): the web app in `src/`, `tkitchen board` serving it with `/v1/health` through `modules/board-http/`. Tickets 01 to 03 now grow modules (`identities`, `cards`, `chat`, `live`, `waiter`) beside `board-http`, and web screens reach each module only through its `web.ts`.
- Answers tkitchen K1 (the workspace). Words follow tkitchen `CONTEXT.md`: a ping is a **Trigger**, a card is a **Thread** of the new kind `board:<card>`.
- Skills: `/trek` walks this map one ticket, one slice; `grill-with-docs` + `domain-modeling` for grilling tickets.
- Durable Pi plan: `my-home/.scratch/durable-pi/plan.md`.

## Decisions so far

- [D1 Hosting](ledger.md): local and portable: the board and the waiter run on the same host (laptop or home PC), exposed at a URL while running; GitHub sign-in decides membership. Replaced Cloudflare hosting.
- [D2 Users](ledger.md): personal projects first, not work colleagues.
- [D3 Who may ping](ledger.md): any member writes `@waiter`; only the owner's bot acts, on the owner's machine.
- [D4 Waiter v1](ledger.md): reads the thread and replies only.
- [D5 Columns](ledger.md): Todo / Doing / Done, moved by people only.
- [D11 Repo](ledger.md): built inside tkitchen, after restructuring it into vertical modules (supersedes D6).
- [D7 Sign-in](ledger.md): GitHub OAuth in the Worker; a person is `github:<numeric id>`.
- [D8 Board per host](ledger.md): each host has its own board and store; nothing syncs between hosts.
- [D9 Borrow cookout's patterns](ledger.md): mattpocock/cookout has no license, so we rewrite its patterns (SSE with revocation, webhook delivery with retries, module seams, lint ratchet) on our own stack, not fork it.
- [D10 UI](ledger.md): our own UI, built with shadcn/ui.
- [D12 Expose URL](ledger.md): `tkitchen board` takes `--public-url` (BYO Cloudflare Named Tunnel on `board.<domain>` on home PC; localhost-only on work laptop).
- [D13 Host owner](ledger.md): single host owner (`ownerGithubId`) creates cards, invites, removes, and soft-deletes; invitees see only their cards; strangers get `403` on writes.
- [D14 Invites & Close sharing](ledger.md): one active multi-use invite link per card; "Close sharing" revokes link + kicks all non-owners + closes SSE streams; individual kick also revokes active link; new invite generates a fresh token.
- [D15 Board store](ledger.md): separate `~/.tkitchen/board.db` beside `kitchen.db`.
- [D16 Live SSE chat](ledger.md): single per-user SSE stream (`GET /v1/stream`) + HTTP `POST` writes + `?after=<seq>` catch-up on reconnect; 1-level threads (D9); column moves (D5).
- [D17 Soft-delete](ledger.md): messages kept forever in `board.db`; owner soft-deletes cards (`archived_at = now`), revoking invites and closing non-owner streams (no archive viewer in Slice 1).
- [D18 `@waiter` placeholder](ledger.md): messages record `MessageId` + `mentionsWaiter` (word-boundary case-insensitive `@waiter` outside code spans; no Trigger yet) + `@` mention picker in composer.
- [@waiter reaches the owner's machine](wayfinder/02-waiter-reaches-the-owner.md) (D19–D30): one Waiter ping per `@waiter` Chat entry through a Waiter mailbox in `board.db` (crash-safe, Order slip dedupe, 5 tries then "not delivered" + Retry); status label on the message; notices and export stay git-only; DST on real SQLite.
- [How aiLau's cloud extension dials out](wayfinder/04-ailau-cloud-pattern.md): Current branch uses HTTPS snapshot backups, not a WebSocket mailbox; Worker internals are unverified.

## Slice outcomes

- [Slice 1 — Board and card chat](wayfinder/01-board-and-card-chat.md#slice-1--board-and-card-chat): Delivered and accepted 2026-12-01 at `4a9c21c` ([journal](journal.md#slice-1--board-and-card-chat), [report](verification-slice-1.md)). D12–D18 confirmed in delivered behavior, except D12's tunnel path: issue 06 (real GitHub + Cloudflare tunnel) is still open and unverified.

- [Slice 2 — Waiter ping reaches the kitchen](wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen): Delivered and accepted 2026-12-02 at `38eac95` ([journal](journal.md#slice-2--waiter-ping-reaches-the-kitchen), [report](verification-slice-2.md)). D19–D30 confirmed in delivered behavior; S1 and S4 rest on harness proof (Jev inconclusive).

## Not yet specified

- Notifications when someone is mentioned or the waiter replies (e-mail, browser, none).
- The waiter doing real work: tstack dispatch, opening PRs, moving cards; when observe mode ends and who approves an action.
- Whether board threads become trail in aiNho (through the kitchen export, tkitchen K7).
- One board that moves between hosts (store over R2 + a host lock), instead of one board per host (D8).
- Hosting the board in the cloud (Cloudflare Worker + Durable Objects) so it is up when no host is on; the earlier D1.
- Which orchestrator answers in the end (aiLau, a durable Pi, a plain Pi), beyond v1's reply-only bot.

## Parked ideas

- **Per-card `@waiter` Work DAG** ([work-dag-plan.md](work-dag-plan.md)): When `@waiter` spins up inside a card thread, show a wide 3-pane workspace (Variant B: `Chat | Live Work DAG | Live Queue`) plus a compact progress pill on `CardItem`, backed by `modules/work-dag/` and SSE `work_dag_updated` frames. Throwaway 3-variant UI prototype saved on branch `prototype/work-dag` (`59b5664`).

- **Slice 1 review judgement calls** (not queued at acceptance; see [journal](journal.md#review)): live-stream timer callbacks calling SQLite outside the error handler, host-owner change, two boards on one `board.db`, hand-rolled New card modal, and smaller items.

## Out of scope

- The aiNho viewer and the tstack companion UI (user, 2026-11-25).
- Work colleagues and work data in v1 (D2).
