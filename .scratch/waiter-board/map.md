# Waiter board

## Destination

A local-hosted kanban board, run on whichever machine hosts it and exposed at a URL while it runs, where each card is a Slack-style thread: people sign in with GitHub, the owner invites others by link and can remove them, members chat live, and a message with `@waiter` becomes one tkitchen Trigger in the host's own tkitchen, where a bot on that host reads the thread and replies in it. Each card can hold a plan that agents write, people approve on the board, and workers carry out, the plan runner's phases 2 to 5 (D49, 2026-12-04); a card with work under way shows it beside its chat as a live Work DAG. The way is clear when every ticket below is resolved and cut.

## Notes

- Grill ledger: [ledger.md](ledger.md) (decisions D1–D48); evidence: [grounding.md](grounding.md). Verification profile: model+dst.
- Built inside tkitchen (D11). The restructure that comes first: [kitchen-modules plan](../kitchen-modules/overview.md). Its skeleton is live (phases 1 to 10, 2026-11-26): the web app in `src/`, `tkitchen board` serving it with `/v1/health` through `modules/board-http/`. Tickets 01 to 03 now grow modules (`identities`, `cards`, `chat`, `live`, `waiter`) beside `board-http`, and web screens reach each module only through its `web.ts`.
- Answers tkitchen K1 (the workspace). Words follow tkitchen `CONTEXT.md`: a ping is a **Trigger**, a card is a **Thread** of the new kind `board:<card>`.
- Skills: `/trek` walks this map one ticket, one slice; `grill-with-docs` + `domain-modeling` for grilling tickets.
- Durable Pi plan: `my-home/.scratch/durable-pi/plan.md`.
- Work DAG (user, 2026-12-04): graduated from Parked ideas into [A card shows its Work DAG](wayfinder/06-card-shows-its-work-dag.md) and [Who writes a card's Work DAG](wayfinder/07-who-writes-the-work-dag.md); source plan [work-dag-plan.md](work-dag-plan.md), prototype `prototype/work-dag` (`59b5664`, Variant B). The plan runner's phase 5 names the same panel; ticket 06 decides whether it reads its own store or the plan runner's work rows.
- Plan runner: `my-home/docs/plan-runner/current-stack-plan.md` (2026-12-02). The `@waiter` of a card is its **judge**: a fresh Pi SDK session in the host per judgment event, no pi-durable (D31). Ticket 03 builds its reply-only start (phase 1). D49 (user, 2026-12-04) brings phases 2 to 5 onto this map, in order: tickets 08 to 11. The plan's own suggestion of a separate `.scratch/plan-runner/` trek is dropped.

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
- [D31 The waiter is the card's judge](ledger.md): from the plan runner. A fresh Pi SDK session in the host reads the whole chat and ends with one `decide`; `reply` posts the answer. Ticket 03 now asks only what the plan leaves open (moves in v1, where the hold lives, router wake, waiter as author, `replied` and failure status, caps).
- [The waiter reads and replies](wayfinder/03-waiter-reads-and-replies.md) (D32–D48): reply + escalate moves; judge state in `kitchen.db` v2 (`judge_hold`, `judge_session`, `ping_answer`) + idempotent outbox; `JudgeRouter` woken by Deliverer `notify()` (no polling); waiter-authored Chat entries (`author_id = 'waiter'`, no letter); `waiter_rev` projection (`thinking`, `replied`, `not_answered` + reason + Retry); caps (1/host, 10/card/hr, 180 s deadline); Pi 1.7.0 + `decide`-only tool; `board.lock`; archived cards skipped/aborted/suppressed; accepted on this machine (second laptop is [05](wayfinder/05-host-on-the-second-laptop.md)).
- [D49 Plan runner on this map](ledger.md): phases 2, 3, 4, 5 of the plan runner are built here, in order (tickets 08 to 11); the container spike (phase 0) waits; phase 1 is slice 3.
- [Plans move by themselves](wayfinder/09-plans-move-by-themselves.md) (D72–D77): `WorkerRunner` port with `LocalTerminalPiRunner` (`pwsh` + interactive `pi` + PID, swappable for Docker later); `tkitchen plan|work|question|step` CLI talking to a separate loopback-only `127.0.0.1:0` `/v1/tk/plans/:planId/...` server with `sha256(RUN_TOKEN)` scope checks; judge work moves replayed via Slice 3's durable `judge_session` outbox; `"dispatcher"` `run-finished:<runId>` Trigger; `PlanRouter` mechanical-first pass (0 judge calls) + judge wake on failure/concern/findings/new questions; clean-slate restart + `MAX_RUNS = 3`; `model+dst` (`plans-move.mjs`, `sim/plans-move.sim.ts`).

- [Agents plan a card](wayfinder/10-agents-plan-a-card.md) (D80–D90): real run on the owner's models (`TKITCHEN_WORKER_MODEL`, one for all roles); planner Revise continues its session stored in `kitchen.db` (same program, < 200k tokens, else fresh); verifier findings blocker | warning with addressed/ignored answers; hard block on submit (no force), 3 blocked checks → "blocker needs you"; judge-written chat summary past ~60k + `chat_search` through an in-process `JudgeGate` fixed to one card; owner's change request opens a plan, a member's asks the owner first (ends D4); judge sorts question | quick | plan (quick → plan loop until [16](wayfinder/16-workflow-blueprints-and-quick-loop.md)); dispatcher failure rules tstack-style (setup failure pauses all, 3 in a row pause a card, 30 min note, 2 h kill) for local and Docker runners; five guides in the CLI via `tkitchen guide <role>`.

- [The board runs a plan](wayfinder/11-the-board-runs-a-plan.md) (D105–D114): `kitchen.db` is the single source of truth for card plans, Q&A, findings, and lifecycle (clicking an option in Plan/Projections or answering in Chat both update `kitchen.db` live); clicking a card opens a Big Split Modal (`Chat` left | pluggable `Workspace plugin` slot right, starting with Plan/Projections); 3-role card permissions (`owner | editor | viewer`, default `editor` on invite, Members dropdown, `viewer` cannot trigger `@waiter`, core `422 HumanRequired` + immutable `{ id, name, kind }` actor snapshot); explicit `[Verify Plan]` button enabled once all open questions settle (carrying forward through blocker-fix revisions); mandatory comment on Reject + live latest-rev SSE (`plan_updated` with monotonic `planSeq`) + `409 stale` race safety net; `"Needs you"` header filter toggle + per-card derived badges; Slice 5 D78 real-board CLI test seams; Work DAG ([06](wayfinder/06-card-shows-its-work-dag.md)) and Playwright verification station ([17](wayfinder/17-playwright-verification-station.md)) stay follow-up plugins.

## Slice outcomes

- [Slice 1 — Board and card chat](wayfinder/01-board-and-card-chat.md#slice-1--board-and-card-chat): Delivered and accepted 2026-12-01 at `4a9c21c` ([journal](journal.md#slice-1--board-and-card-chat), [report](verification-slice-1.md)). D12–D18 confirmed in delivered behavior, except D12's tunnel path: issue 06 (real GitHub + Cloudflare tunnel) is still open and unverified.

- [Slice 2 — Waiter ping reaches the kitchen](wayfinder/02-waiter-reaches-the-owner.md#slice-2--waiter-ping-reaches-the-kitchen): Delivered and accepted 2026-12-02 at `38eac95` ([journal](journal.md#slice-2--waiter-ping-reaches-the-kitchen), [report](verification-slice-2.md)). D19–D30 confirmed in delivered behavior; S1 and S4 rest on harness proof (Jev inconclusive).

- [Slice 3 — The waiter answers on the card](wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card): Delivered and accepted 2026-12-06 at `8918a48` on branch `tstack-3eabe9e3` ([journal](journal.md#slice-3--the-waiter-answers-on-the-card), [report](verification-slice-3.md)), not yet merged into `feature/waiter-board`. D31–D48 delivered; D68, D69 added. S1, S3, S4 rest on harness proof (Jev inconclusive). Issue 21 (J7, real model) still open. Follow-up: [12 Judge crash fences](wayfinder/12-judge-crash-fences-hardening.md).

- [Slice 4 — A card holds a plan](wayfinder/08-a-card-holds-a-plan.md): Accepted 2026-12-07 at `c30925e`, fast-forwarded into `feature/waiter-board` 2026-12-07 (plan `plans/08-a-card-holds-a-plan.md`, issues 22–24 closed; `verification-slice-4.md`, FB-1..FB-12 verified; D70, D71). Plan runner phase 2: `modules/plans`, tests and sim only.

- [Slice 5 — Plans move by themselves](wayfinder/09-plans-move-by-themselves.md#slice-5--plans-move-by-themselves): Accepted 2026-12-10 at `166824f` on `feature/waiter-board` ([journal](journal.md#slice-5--plans-move-by-themselves), [report](verification-slice-5.md); FB-1..FB-14 verified; D78, D79). Cut 2026-12-08 at `7879b83` (plan `plans/09-plans-move-by-themselves.md`, issues 25–28 closed; D72–D77; `INV-023..INV-028`, `PRG-005`). P1–P4 proven at Tier 2 (D78); real-CLI seams with ticket 11, real-model run with issue 21. Plan runner phase 3: loopback `/v1/tk/plans/:planId/...` + CLI, `modules/dispatcher` (`LocalTerminalPiLauncher`), `modules/router` (`PlanRouter`), judge plan-move outbox replay, `sim/plans-move.sim.ts`.

- [Slice 6 — Agents plan a card](wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card): Cut 2026-12-10 at `b0d54f4` (plan `plans/10-agents-plan-a-card.md`, issues 29–35, D80–D104, `INV-029..INV-034`, `PRG-006`, `PRG-007`). AFK issues 29–34 closed after QA; HITL issue 35 and `/indicate` pending.

- [Slice 7 — The board runs a plan](wayfinder/11-the-board-runs-a-plan.md#slice-7--the-board-runs-a-plan): Cut 2026-12-29 at `79fa3cd` (plan `slices/s07-the-board-runs-a-plan/plan.md`, tasks 36–45, D105–D114, `INV-035..INV-038`, `PRG-008`; follow-up ticket [17](wayfinder/17-playwright-verification-station.md)). Planned — implementation and `/indicate` pending.

## Not yet specified

- Notifications when someone is mentioned or the waiter replies (e-mail, browser, none).
- Workers in containers & token brokering: graduated 2026-12-09 (from Mimer architecture transfer) into [Local Docker worker, sandbox boundary & token broker](wayfinder/13-docker-worker-and-token-broker.md) (replaces `LocalTerminalPiRunner` behind `WorkerRunner` once Ticket 11 lands).
- Formal checker on every machine: raised 2026-12-10 in the slice 5 retro as [The formal checker is a pinned dependency](wayfinder/15-formal-checker-as-a-pinned-dependency.md) (option (a): pinned devDependency + `pnpm formal`; open: repo access, committed `dist/`, which checks join `pnpm run check`).
- Workflow blueprints & the quick loop: raised 2026-12-10 in the ticket 10 grill (D86) as [Workflow blueprints and the quick loop](wayfinder/16-workflow-blueprints-and-quick-loop.md) (YAML picks proven blocks; bugfix loop ships without a person and reports repro + proof).
- The GitHub & ADO loop (plan runner phase 6): graduated 2026-12-09 into [GitHub & ADO reconciliation poller, PR ownership & FIFO outbox](wayfinder/14-github-ado-poller-and-fifo-outbox.md). The trail into aiNho (phase 7) and the one cloud host (phase 8) remain parked past Ticket 11.
- tstack as an executor for big steps (plan runner 5.3 and open decision 1).
- Whether board threads become trail in aiNho (through the kitchen export, tkitchen K7). The plan runner's phase 7 imports judge and worker sessions.
- One board that moves between hosts (store over R2 + a host lock), instead of one board per host (D8).
- Hosting the board in the cloud (Cloudflare Worker + Durable Objects) so it is up when no host is on; the earlier D1. The plan runner's phase 8 moves the whole host to one cloud host (leaning Cloudflare, its 5.4).

## Parked ideas

- **Slice 1 review judgement calls** (not queued at acceptance; see [journal](journal.md#review)): live-stream timer callbacks calling SQLite outside the error handler, host-owner change, two boards on one `board.db`, hand-rolled New card modal, and smaller items.

## Out of scope

- The aiNho viewer and the tstack companion UI (user, 2026-11-25).
- Work colleagues and work data in v1 (D2).
