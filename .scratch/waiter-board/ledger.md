# Ledger: waiter-board

Requirement (user, 2026-11-25): a shared place where people chat and ping a bot. A kanban board; each card is a Slack-style thread. Clicking a card opens its chat. A card has one or more members; the owner shares an invite link, invitees see the card on their own board, and the owner can remove members. Plain chat triggers nothing; only a message with `@waiter` sends one Trigger to an orchestrator bot (aiLau or a durable Pi, undecided), which reads the thread's context and acts. Not part of the aiNho viewer or the tstack companion UI.

Status: charted into map.md (2026-11-25, user chose a map).

Loaded by pick-flow -> grill-with-docs, 2026-11-25, from my-home session (durable Pi plan, `my-home/.scratch/durable-pi/plan.md`). Answers tkitchen K1 (the workspace). Lives here until the new repo exists, then moves.

Verification profile: model+dst. Reason: membership changes (invite, remove) must cut access at once, an `@waiter` must make exactly one Trigger across reconnects and retries, and the bot may be offline when it is pinged.

## Decisions

- D1 accepted (user, 2026-11-25; supersedes the Cloudflare-hosted D1): the board is local-hosted and portable: it runs on whichever machine hosts it (work laptop or home PC), the waiter runs on that same host, and an `@waiter` Trigger goes straight into that host's tkitchen. While it runs, the host exposes it at a URL; reachability is "who knows the URL", and GitHub sign-in (D7) still decides who is a member. Supersedes: Worker + Durable Object per card; K-cost no longer applies. Consequence: ticket 02 needs no machine-to-machine connector.
  Flow: host runs board + waiter → exposes a URL → friend opens URL → GitHub sign-in → card → `@waiter` → host's kitchen → waiter replies.
- D8 accepted (user, 2026-11-25; was K-hostdata): each host has its own board and its own store; a card lives on the machine it was made on. Nothing syncs between hosts. Later option (not v1): one board that moves with the host (upload/download the store over R2 like aiNho sync, plus a host lock so only one machine hosts at a time).
- D9 accepted (user, 2026-11-25): borrow mattpocock/cookout's patterns, not its code. Reasons: no license anywhere (no LICENSE file, GitHub `license: null`, npm `@ai-hero/cookout` has no license field), so its code is all rights reserved; it changes ~200 tickets a day (v0.8.0, created 2026-11-22); its server is Effect v4 throughout; and it has none of GitHub sign-in, per-card membership/invites, exactly-once mention delivery, or a kanban. We rewrite on our own stack: SSE live updates where ending a credential closes its open streams (cookout ADR 0063); webhook delivery with a `callId`, persisted retries and resume on restart; one-level threads and `@name` parsing rules; the module layout (public `index.ts`, internals in `lib/`, private `tests/`); module seams enforced by dependency-cruiser; the lint ratchet (per-file per-rule baseline, growth fails) and a guard that refuses lint loosening; small generic lint rules (branded ids, no unsafe `as`, max file tokens, glossary terms from `CONTEXT.md`).
- D10 accepted (user, 2026-11-25): our own UI, built with shadcn/ui (Radix + Tailwind). cookout's UI lint (one component per file, no ternaries; its ADR 0080) is not borrowed, since it fights shadcn's generated components.
- K-expose open, waits-on: user. How the host gets its URL (Cloudflare quick tunnel with a random URL, a named tunnel with a fixed hostname, other), and whether the work laptop may expose one (company policy).
- D2 accepted (user, 2026-11-25): v1 users are people on personal projects, not work colleagues. Work data on personal infrastructure is out until cleared at work.
- D3 accepted (user, 2026-11-25): any member may write `@waiter`; only the card owner's bot acts, on the owner's machine.
- D4 accepted (user, 2026-11-25): v1 waiter reads the thread and replies only (observe mode). Real actions (tstack dispatch, PRs) come later.
- D5 accepted (user, 2026-11-25): fixed columns Todo / Doing / Done; only people move cards in v1.
- D6 superseded by D11 (2026-11-25). Was: a new repo, separate from tkitchen.
- D11 accepted (user, 2026-11-25; supersedes D6): the board is built inside tkitchen, and tkitchen is restructured into vertical modules on cookout's patterns first. Plan: `.scratch/kitchen-modules/overview.md`. K-name closed (no new repo).

## Open

- D7 accepted (user, 2026-11-25; was K-id): sign-in with GitHub, built in the Worker (GitHub OAuth app; client id/secret as Worker secrets; a session cookie). Chosen over Cloudflare Access (no seat limit, no Zero Trust setup) and over link-only (no proven identity). Default recorded: a person is keyed by GitHub's numeric user id, not the login (logins can be renamed); the login is shown. Trigger `actor` = `github:<id>`. Left to the implementer: where sessions live (signed cookie or a store), cookie lifetime.
  Flow: open invite link → "Sign in with GitHub" → OAuth callback → session cookie → card checks membership → join.
- K-invite open, waits-on: user. Invite link: one use or many, expiry, and that removing a member cuts their access at once (open sockets too).
- K-bot open, waits-on: repo. What connects the owner's machine to the board: a new small connector, a tkitchen producer, or aiLau's cloud extension.
- K-trigger open, waits-on: repo. Where the `@waiter` Trigger is first written (the card's Durable Object or the owner's local kitchen) and how it reaches the bot exactly once.
- K-context open, waits-on: user. What thread context the bot gets (whole thread or since the last `@waiter`, a cap, untrusted text as id + summary).
- K-reply open, waits-on: user. How the bot answers (as a `waiter` member in the thread; one final message or streamed).
- K-offline open, waits-on: user. What happens when the owner's bot is offline at ping time (queue and show "waiting", or refuse).
- K-machine open, waits-on: user. Which of the owner's machines takes the ping when both are online (tkitchen K6).
- K-boardstore open, waits-on: repo. Where a user's board (list of cards) lives: a Durable Object per user, or D1.
- K-retention open, waits-on: user. How long threads are kept and who can delete a card.
- K-cost superseded by D1 (2026-11-25). Was accepted (repo, 2026-11-25): Durable Objects run on the Workers Free plan, SQLite-backed only; over a daily free limit, further operations of that type fail until 00:00 UTC (developers.cloudflare.com/durable-objects/platform/pricing). Cloudflare Access consumes one seat per signed-in person; once seats run out, new people are blocked (cloudflare-one seat-management). Free seat count not confirmed in docs read.
- K-name closed by D11 (2026-11-25): no new repo.

deliveries: 3 (board + multi-user card chat; `@waiter` Trigger + owner's bot connection; bot reads and replies)
modules: 2 (new repo; tkitchen glossary/Thread kind, maybe a station)
contract: y (new Thread kind `board:<card>`, Trigger source `board`, wire protocol between board and bot)
Size check: open=12 closed=6 waits=[] deliveries=3 modules=2 contract=y trend==
Size check: open=11 closed=7 waits=[] deliveries=3 modules=2 contract=y trend=-
Size check: open=10 closed=8 waits=[] deliveries=3 modules=2 contract=y trend=-
Size check: open=11 closed=7 waits=[] deliveries=3 modules=2 contract=y trend=+ (D1 reopened)
Size check: open=12 closed=8 waits=[] deliveries=3 modules=2 contract=y trend=+ (D1 re-decided: local portable host)
Size check: open=11 closed=9 waits=[] deliveries=3 modules=2 contract=y trend=-
Size check: open=11 closed=11 waits=[] deliveries=3 modules=2 contract=y trend=- (D9 borrow cookout patterns, D10 own shadcn UI)
Size check: open=10 closed=13 waits=[] deliveries=3 modules=1 contract=y trend=- (D11 build in tkitchen, K-name closed)

## Ticket 01: Board and card chat (started 2026-11-26)

Decisions:
- D12 accepted (user, 2026-11-26; closes K-expose): `tkitchen board` stays tunnel-agnostic and listens locally (`127.0.0.1:<port>`), taking `--public-url <url>` (or config/env `publicUrl`, defaulting to the local bind URL). OAuth callback URL, invite links, and `Secure` cookie flag derive from `publicUrl`. Home PC exposes a dedicated subdomain (`board.<domain>`, no Cloudflare Access in front so friends can use GitHub OAuth) via a Cloudflare Named Tunnel (free tier: 1 of 1,000 tunnels); work laptop stays localhost-only (`my-home/.scratch/durable-pi/plan.md` L35-36: nothing inbound, no `cloudflared.exe`).
  Flow: `Alice --HTTPS--> Cloudflare Named Tunnel (board.<domain>) --HTTP--> tkitchen board (127.0.0.1:3000)`
  Left to implementer: exact env/config key name for `publicUrl` and OAuth client credentials.
- D13 accepted (user, 2026-11-26; closes K-auth-local): Single host owner (pinned by config/env `ownerGithubId`, keyed as `github:<numeric id>` per D7). Only the host owner may create cards, create/revoke invites, and remove members. Invited GitHub users see only cards they are currently members of (and may chat + move those cards). Signed-in strangers with no memberships see an empty board and get `403` on card creation or non-member cards.
  Flow: `Owner -> create/invite/remove/chat | Alice (member of Card 1) -> sees Card 1, chat & move | Bob (stranger) -> empty board, 403 on write`
  Left to implementer: signed cookie vs session table and cookie lifetime (per D7).
- D14 accepted (user, 2026-11-26; closes K-invite): Each card has at most one active multi-use invite link (open to any GitHub user who has it, no expiry needed because owner controls it explicitly). Owner has **"Close sharing"** which revokes the active invite link, kicks **every** non-owner member from the card, and immediately closes all their open SSE streams (D9 pattern); card disappears from their boards. Owner can also remove an individual member (removes them, closes their SSE stream, and revokes the active invite link so they cannot immediately rejoin with the old link while other members stay). Clicking **"Create invite link"** again generates a brand-new token (old tokens stay permanently dead) so people with the new link can join again.
  Flow: `Create invite link (token v1, multi-use) -> Alice & Charlie join -> Close sharing -> revoke v1 + kick Alice & Charlie + close streams -> Create invite link (token v2) -> join again`
  Left to implementer: token length/encoding (cryptographically random via `Random`/`Ids` seam).
- D15 accepted (user, 2026-11-26; closes K-boardstore): Board data lives in a separate SQLite file `~/.tkitchen/board.db` beside `~/.tkitchen/kitchen.db`. `modules/triggers` and `kitchen.db` (`user_version = 1`) stay completely untouched; new board modules own `board.db` and expose `web.ts` contracts to `src/`.
  Flow: `~/.tkitchen/kitchen.db (triggers) | ~/.tkitchen/board.db (identities, cards, members, invites, messages)`
  Left to implementer: exact SQLite table/column DDL and PRAGMA settings (WAL, foreign keys).
- D16 accepted (user, 2026-11-26; closes K-chat-live): Single per-user SSE stream (`GET /v1/stream`) for both live board updates (`card_created`, `card_moved`, `card_deleted`, `card_removed`) and live card chat (`message_created`), paired with plain HTTP `POST` for sending messages and `GET /v1/cards` + `GET /v1/cards/:id/messages?after=<lastSeq>` catch-up on reconnect. One-level threads (D9: replying to a reply attaches to the parent message); Todo/Doing/Done column moves by any card member or owner (D5). On removal or Close sharing, server immediately writes `card_removed` and ends the removed user's open SSE handle(s) (D9).
  Flow: `POST /v1/cards/:id/messages -> SQLite (monotonic seq) -> fan-out to member SSE handles | reconnect -> GET ?after=lastSeq | remove -> delete membership + close SSE handle`
  Left to implementer: SSE heartbeat interval, exact JSON field names on wire events.
- D17 accepted (user, 2026-11-26; closes K-retention): Messages are kept forever in `board.db` (no auto-expiry). Only the host owner may soft-delete (archive) a card (`archived_at = now`); invited members get `403`. Soft-deleting revokes any active invite link, removes non-owner members, closes their open SSE handles (`card_removed`), and hides the card from all board/chat/invite queries (`404`/`410`). Rows remain in `board.db`; no archive viewer or restore UI in slice 1.
  Flow: `Owner clicks Delete -> UPDATE cards SET archived_at = now + revoke invite + remove non-owner members + close SSE handles -> card vanishes live, rows kept in board.db`
  Left to implementer: exact confirmation dialog copy in UI.
- D18 accepted (user, 2026-11-26; closes K-waiter-placeholder; placeholder for 02-waiter-reaches-the-owner.md): Every saved message carries `{ id: MessageId, cardId: CardId, seq: number, parentId: MessageId | null, authorId: UserId, text: string, mentionsWaiter: boolean, createdAt: string }`. `parseMentionsWaiter(text)` strips fenced/inline code spans and matches `/(^|[^\w])@waiter(?=$|[^\w])/i`. Slice 1 records the flag and does nothing else with it (no Trigger written). The chat composer shows a `@` mention picker (`@waiter`) so users insert it without typos.
  Flow: `Composer "@" -> pick @waiter -> POST /v1/cards/:id/messages -> parseMentionsWaiter(text) -> saved with mentionsWaiter=true (no-op in slice 1)`
  Left to implementer: exact mention popover keyboard shortcuts and styling (shadcn).

Invariants:
- INV-001 (from D13): Only the host owner may create cards; non-members may never read, write, or hold an open live stream for a card. — Harm: strangers on the public URL could write to local SQLite or read private card threads. — Model: `invariants["INV-001"]`
- INV-002 (from D14): A removed member can never rejoin using an invite link created before or at their removal. — Harm: kicked user clicks their old invite link and immediately re-enters the card. — Model: `invariants["INV-002"]`
- INV-003 (from D16): A non-member never receives messages posted after removal (neither via SSE nor via catch-up). — Harm: removed user leaks private messages posted after they were kicked. — Model: `invariants["INV-003"]`
- INV-004 (from D17): A soft-deleted (archived) card has no active invite, no non-owner members, and no open live streams. — Harm: archived card remains reachable via old invite link or keeps streaming to former members. — Model: `invariants["INV-004"]`
- PRG-001 (from D16): An active member who missed messages during a disconnect can always catch up (or be removed/archived). — Harm: messages posted during a Wi-Fi drop are permanently lost for an active member. — Model: `progress["PRG-001"]`

Open for this ticket (refreshed after D1/D8/D11 superseded Worker/DO/D1):
(none — ready for handoff)

## Ticket 01 Edges & Proof

Edges (confirmed by user, 2026-11-26):
- Callers and consumers: only the built web app (`src/` → `dist/web`) calling `modules/board-http` over HTTP/SSE. `tkitchen serve`, `round`, `notices`, and `export` (aiNho) stay untouched in Slice 1. Ticket 02 will later consume `MessageId` + `mentionsWaiter`.
- Workload: personal projects (D2) — 1 host owner + ~1–5 friends, tens of cards, hundreds–thousands of messages in `board.db`, <10 concurrent SSE tabs.
- Setup and rollout: home PC runs `tkitchen board --public-url https://board.<domain>` behind a Cloudflare Named Tunnel (no Access policy in front) + GitHub OAuth App (`clientId`, `clientSecret`, `ownerGithubId` via env/config); work laptop & automated tests run localhost-only (`127.0.0.1`) with an injected auth/OAuth seam (no live GitHub needed in tests). No existing `board.db` to migrate.

Deterministic seams (for `model+dst`):
- `Clock`, `Random`, `Ids`, `Scheduler` from `modules/platform/index.ts` (already exists; enforced by `verify:structure`).
- `BoardStore` port (SQLite adapter in `board.db` + in-memory DST double).
- `GitHubOAuthPort` (live HTTPS adapter + fake test/DST adapter).
- `LiveHub` port (in-process SSE stream registry wrapping `ServerResponse` handles + DST spy/fault double supporting disconnect, drop, reorder, and immediate close on revocation).

DST fault matrix (seeded simulation over pure board modules):
- Faults: SSE disconnect/drop mid-chat, duplicate invite redeem, concurrent remove-member vs post-message, concurrent Close sharing vs invite redeem, archive-card while streams open, reconnect catch-up after missed messages, server restart (re-opening `board.db`).
- Oracles: `INV-001` (non-members never hold streams or create cards), `INV-002` (removed member never rejoins with old invite), `INV-003` (no post-removal message leaks via SSE or catch-up), `INV-004` (archived card has no active invite/members/streams), `PRG-001` (active member catches up missed messages on reconnect).

Ticket 01 scope: deliveries=1 modules=5 contract=y (new board modules + HTTP/SSE API + web.ts contracts)
Size check: open=0 closed=7 waits=[] deliveries=1 modules=5 contract=y trend=- (D18 K-waiter-placeholder accepted)
Model check (covers D13, D14, D16, D17): states=370 edges=1610 invariants=4 progress=1 violations=0 stuck=0 deadlocks=0 truncated=n (13.11ms)
Final model check: PASS (370 states, 4 INV, 1 PRG, mutants 5/5, ledger ids all modeled)

## Slice 1 Cutting Gate (2026-11-26)

- **Decision completeness**: PASS
  - D7, D12, D13, D14, D15, D16, D17, D18: all `contract settled` (no open contracts; only local mechanics left to implementer).
  - Final model check: `PASS (370 states, 4 INV, 1 PRG, mutants 5/5, ledger ids all modeled)` run after last ledger decision edit.
  - Deterministic seams settled: `Clock`, `Random`, `Ids`, `Scheduler` (`modules/platform`), `IdentityStore`, `CardStore`, `ChatStore`, `GitHubOAuthPort`, `LiveHub`.
- **Independence**: PASS (`ALLOW`)
  - Candidate scope: `modules/identities/`, `modules/cards/`, `modules/chat/`, `modules/live/`, `modules/board-http/`, `modules/cli/`, `index.ts`, `sim/board.sim.ts`, `src/`, `.verification-skills/verify-tkitchen/features/waiter-board.md`.
  - Pending work checked: `.scratch/waiter-board/issues/` had no prior issues; `.scratch/tkitchen-v1/issues/` are all closed and indicated (`journal.md` present); `kitchen-modules` phases 1–10 and ADRs 0004–0005 are already landed at Base `3bc6f97e7b43348967bc89b9525cceb8f9d935d4`. Zero overlap.
- **Verdict**: `ALLOW` → verification feature `.verification-skills/verify-tkitchen/features/waiter-board.md` registered; Slice 1 cut into issues `01`–`06`.

### Slice 1 Proof Requirements
- **D7 / D12 / D13 / D15** (Slice 1, planned): `tkitchen board --public-url` + GitHub OAuth callback + owner check + separate `board.db` → proven by `modules/cli/tests/parse-board.test.ts` & `modules/board-http/tests/auth.test.ts` + HITL smoke (`06-hitl-live-github-and-tunnel-smoke.md`).
- **D5 / D13 / D14 / D17** (Slice 1, planned): cards, columns, multi-use invites, individual kick revoking invite, Close sharing, soft-delete (`archived_at`) → proven by `modules/board-http/tests/cards.test.ts`.
- **D9 / D16 / D18** (Slice 1, planned): 1-level threads, `@waiter` parser placeholder, single per-user SSE stream + `?after=<seq>` catch-up + immediate SSE close on removal/Close sharing/archive → proven by `modules/chat/tests/chat.test.ts` & `modules/board-http/tests/live-chat.test.ts`.
- **Formal & DST (`model+dst`)** (Slice 1, planned): `INV-001`..`INV-004` + `PRG-001` verified in `.scratch/waiter-board/model/model.mjs` (0 violations, 0 deadlocks, 5/5 mutants killed) and enforced step-by-step by `DST_SEEDS=200 npm run test:sim` (`sim/board.sim.ts`) + `cli.js --trace` conformance check.
- **D10 / D18 UI** (Slice 1, planned): `src/` web app using `modules/*/web.ts` only → proven by `npm run verify`, `modules/board-http/tests/web-e2e.test.ts`, `board.sh`, and HITL smoke on home PC.

## Ticket 02: @waiter reaches the owner's machine (started 2026-12-01)

Loaded by pick-flow -> trek -> grill-with-docs, 2026-12-01. Slice 1 accepted at `4a9c21c`; issue 06 (HITL tunnel smoke) still open, does not touch this ticket's scope. Placeholder consumed: D18 (`mentionsWaiter` on every chat entry). Verification profile: model+dst (unchanged; this ticket carries the map's exactly-once and offline promises).

Open (size record):
- K-bot / K-trigger open, waits-on: user. How the board's Trigger gets into `kitchen.db`: board process writes it through `modules/triggers` (library), or `tkitchen serve` runs a board Producer that reads `board.db`; and whether a crash between the chat-entry commit (`board.db`) and the Trigger write (`kitchen.db`) can lose a ping.
- K-id open, waits-on: user. Trigger id recipe, and what "a resent message" means: the same chat entry delivered twice (board→kitchen retry), or the person sending the same text twice / the browser re-POSTing (today every POST gets a fresh server id, so this needs a client-made key).
- K-meta open, waits-on: repo+user. `Trigger.meta` is typed `BaseMovedMeta` and `parseTriggerMeta` throws on anything else, so one board Trigger in `kitchen.db` breaks `listTriggers` (notices, history) and export. Shape of the widened meta, and what export/aiNho gets.
- K-offline open, waits-on: user. What members see: "received" when the kitchen has the Trigger, and what while the kitchen (`serve`) or the waiter is not running.
- K-reply-placeholder open, waits-on: user. Placeholder for ticket 03: who posts "received" into the card and as whom (`ChatEntry.authorId` is `UserId` = `github:<id>` only; the waiter has no GitHub id).
- K-thread open, waits-on: repo. Settle the proposed CONTEXT terms: Thread `board:<card>`, Producer `board`, Trigger `source: board`, `actor: github:<id>`, `human: true`, `addressed: direct`, `text` untrusted.
- K-seams open, waits-on: repo. Deterministic seams for the hand-off (delivery port with crash/duplicate/drop faults; existing Clock/Ids).
deliveries: 1 (one slice: @waiter → one Trigger + "received")
modules: 5 (chat, triggers, board-http, cli composition root, export/notices readers; maybe a new `waiter` module)
contract: y (new Thread kind and Trigger source; `Trigger.meta` widens; kitchen.db readers change)
Size check: open=7 closed=0 waits=[] deliveries=1 modules=5 contract=y trend==

Decisions:
- D19 accepted (user, 2026-12-02; closes K-bot / K-trigger): **waiter mailbox** (outbox pattern) in `board.db`. Posting a chat entry with `mentionsWaiter = true` writes the entry and one mailbox letter (`waiter_delivery`: `entry_id` unique, `status pending|delivered`, `attempts`, `due_at`, `delivered_at`) in ONE `board.db` transaction. A deliverer inside `tkitchen board` writes the Trigger to `kitchen.db` through `KitchenStore.insertEvent` (`INSERT OR IGNORE` on a fixed id, D20 pending), then marks the letter `delivered`. Event-driven, no polling (user: "wake B2"): `deliverer.wake()` after the commit (in-process, like `LiveHub` fan-out), once on board start (crash recovery), and one `Scheduler` timer at `due_at` only after a failed attempt (backoff, D9 cookout pattern). Nothing runs while the mailbox is empty. Rejected: A (board writes `kitchen.db` inline; a crash between the two commits loses the ping), C (`serve` reads `board.db` each round; up to 15 min, needs `serve` running).
  Consequence: two processes write `kitchen.db`, so `KitchenStore` gains `PRAGMA journal_mode = WAL` + `busy_timeout` (as the board stores have).
  Flow: `POST → [chat entry + letter(pending)] one tx → wake() → insertEvent (OR IGNORE) → letter delivered | locked → attempts+1, timer at due_at | crash → start → wake()`
  Left to implementer: backoff numbers, module placement of the deliverer (likely a new `modules/waiter/`), table DDL.

Invariants (ticket 02):
- INV-005 (from D19): One `@waiter` chat entry makes at most one Trigger in `kitchen.db`, across retries and board crashes. — Harm: the waiter answers the same ping twice. — Model: `mailbox.mjs invariants["INV-005"]`
- INV-006 (from D19): A saved `@waiter` chat entry always has its mailbox letter (one `board.db` transaction). — Harm: a crash between two writes silently loses the ping. — Model: `mailbox.mjs invariants["INV-006"]`
- INV-007 (from D19): A letter is marked delivered only after `kitchen.db` holds its Trigger. — Harm: the card says received but the kitchen never got the ping. — Model: `mailbox.mjs invariants["INV-007"]`
- PRG-002 (from D19): A pending letter is always delivered once the board runs and `kitchen.db` is writable. — Harm: a ping sits in the mailbox forever after a crash or a lock. — Model: `mailbox.mjs progress["PRG-002"]`

Model note: ticket 02 lives in `model/mailbox.mjs` (+ `mailbox-mutants.mjs`) so slice 1's `model.mjs` trace conformance stays untouched.
Model check (covers D19): states=120 edges=241 invariants=3 progress=1 violations=0 stuck=0 deadlocks=0 truncated=n (3.02ms); mutants 4/4 killed
Size check: open=6 closed=1 waits=[] deliveries=1 modules=5 contract=y trend=-
- D20 accepted (user, 2026-12-02; closes K-id): **browser-made send key**. The composer makes a random `sendKey` when a message is started; `POST /v1/cards/:id/messages` carries `{ text, parentId?, sendKey }`; `ChatService.postEntry` stores it unique per `(card, author, sendKey)` and, on a repeat, returns the saved entry and writes nothing (no second letter). Trigger id = `sha256("board-waiter" \0 cardId \0 entryId)` (source identity + version, `.scratch/tkitchen-v1/plan.md` ID recipe; chat entries are never edited). Rejected: A (id from entry only; a double click pings twice), C (match on text; swallows a deliberate repeat).
  Flow: `click Send (sendKey k) → reply lost → Send again (k) → same entry returned → one letter → one Trigger`
  Left to implementer: key format/length, whether a missing `sendKey` is 400 or server-generated (old clients: none exist outside `src/`).
- INV-008 (from D20): One Send (one `sendKey`) saves at most one chat entry, however many times the browser POSTs it. — Harm: a Wi-Fi blip shows the message twice and pings the waiter twice. — Model: `mailbox.mjs invariants["INV-008"]`
Model check (covers D19, D20): see run 2026-12-02; violations=0 deadlocks=0; mutants 5/5 killed
Size check: open=5 closed=2 waits=[] deliveries=1 modules=5 contract=y trend=-
- D21 accepted (user, 2026-12-02; closes K-meta, narrowed by user: "tkitchen notices should be a separate thing"): board Triggers share the one `event` table in `kitchen.db`; `Trigger.meta` is chosen by `source`: `git → BaseMovedMeta { base, oldHead, newHead }`, `board → WaiterPingMeta { cardId, entryId, seq }` (missing). One shared per-source parser in `modules/triggers` replaces `parseTriggerMeta` and export's copy. Notices stays git-only: `formatHistory` reads `listTriggers({ source: "git" })` (SQL filter), output unchanged. Rejected: A (fake git fields), C (loose meta), D (separate `waiter_ping` table; a ping would stop being a Trigger).
  Flow: `event: git rows + board rows → notices: WHERE source='git' (unchanged output) | rounds: own git Triggers (type change only) | export: D22`
  Left to implementer: union type naming, parser placement inside `modules/triggers`.
Size check: open=5 closed=3 waits=[] deliveries=1 modules=5 contract=y trend== (K-export split out of K-meta)
- D22 accepted (user, 2026-12-02; closes K-export, split from K-meta): `tkitchen export` skips board Triggers for now: `ReadOnlyExportStore.rowsAfter` reads `WHERE seq > ? AND source = 'git'`; schema stays `tkitchen.export/1`, output identical to today. Board rows in aiNho stay the map's "Not yet specified" (K7) and become their own ticket; that ticket must bump the schema and re-export from a reset, since the cursor already passed skipped board rows. Rejected: B (include now, `tkitchen.export/2`; sends friends' untrusted chat into aiNho by default).
  Flow: `export → event WHERE source='git' → header tkitchen.export/1 → 40 git lines → end cursor (last git seq)`
Size check: open=4 closed=4 waits=[] deliveries=1 modules=5 contract=y trend=-
- D23 accepted (user, 2026-12-02; closes K-offline policy, user chose B over retry-forever): the deliverer gives up after 5 failed tries with backoff (cookout pattern, about 15 s: 0, 1, 2, 4, 8 s) and marks the letter `failed`; members see "not delivered". `serve` need not run (D19 writes `kitchen.db` directly); "received" = the kitchen has the Trigger, not that the waiter read it (ticket 03).
  PRG-002 reworded: a pending letter always ends `delivered` or `failed`, never stuck pending.
  Model finding (INV-009, open): crash after the kitchen write but before marking, then a lock for 5 tries → letter `failed` while `kitchen.db` holds the Trigger. Fix pending user choice (D24).
  Left open: what members can do with a `failed` ping (resend as new entry vs re-queue the same letter) → asked with D24.
Size check: open=5 closed=5 waits=[] deliveries=1 modules=5 contract=y trend=+ (INV-009 gap found by model)
- D24 accepted (user, 2026-12-02; closes INV-009 gap and the failed-ping action): both (Option C). (A) Before marking a letter `failed`, the deliverer reads `kitchen.db` for event `<id>` (WAL reads pass `serve`'s write lock); found → `delivered`. (B) A `failed` ping shows "not delivered" + **Retry** for any card member: `POST /v1/cards/:id/messages/:entryId/waiter-retry` puts the same letter back to `pending`, `attempts = 0`, `wake()`; same entry, same Trigger id, so INSERT OR IGNORE keeps one Trigger. Rejected: A alone (re-post makes a duplicate chat line), B alone (status can lie).
  Flow: `locked ×5 → read kitchen: event there? yes → delivered | no → failed → Retry → pending → wake()`
  Left to implementer: route naming, Retry button placement.
- INV-009 (from D23, D24): A letter shown as not delivered has no Trigger in `kitchen.db`. — Harm: the card says not delivered while the waiter will still act; a resend pings it twice. — Model: `mailbox.mjs invariants["INV-009"]`
Model check (covers D19, D20, D23, D24): states=753 edges=1648 invariants=5 progress=1 violations=0 stuck=0 deadlocks=0 truncated=n (11.62ms); mutants 6/6 killed
Size check: open=4 closed=6 waits=[] deliveries=1 modules=5 contract=y trend=-
- D25 accepted (user, 2026-12-02; closes K-reply-placeholder): status label, not a chat line. `ChatEntry` gains `waiter: null | { status: "sending" | "received" | "not_delivered" }` read from the mailbox letter; `LiveFrameKind` gains `"waiter_status"` `{ cardId, entryId, status }` broadcast to card members on each change; catch-up (`GET …/messages?after=`) carries the current status. Authors stay `UserId`. Placeholder for ticket 03 (`placeholder for 03-waiter-reads-and-replies.md`): the `waiter.status` field and `waiter_status` frame; ticket 03 adds `replied` and the waiter's real answer. Rejected: B (waiter posts "received" now; widens `authorId`, still needs a label for not-delivered).
  User note for ticket 03 (2026-12-02): "the @waiter will reply … the ping can be just a question and need the waiter's answer" — the answer should appear as the waiter's reply under the ping.
  Flow: `letter pending → "sending to waiter…" → delivered → "✓ received" | failed → "not delivered · Retry"` (each change → waiter_status frame)
Size check: open=3 closed=7 waits=[] deliveries=1 modules=5 contract=y trend=-
- Slices (user, 2026-12-02): ticket 02 and ticket 03 stay separate slices; this slice shows the status label, ticket 03 adds the waiter's reply.
- D26 accepted (user, 2026-12-02; closes K-thread): `CONTEXT.md` updated in this session, no issue: **Producer** renamed **Source** (user: "could just be a Source"), matching `Trigger.source` (`git` writes during a Round, `board` writes a Waiter ping); Thread kinds gain `board:<card>`; new **Waiter ping** (source `board`, Thread `board:<card>`, actor `github:<id>`, human, addressed `direct`, text untrusted) and **Waiter mailbox**; "Proposed" section removed. README line 3 follows. `npm run lint` ratchet holds after the edit. Pending: the name for the browser's send key (user proposed "Place order").
Size check: open=2 closed=8 waits=[] deliveries=1 modules=5 contract=y trend=-
- D26 addendum (user, 2026-12-02): the browser's key is an **Order slip** (field `orderSlip`; placing an order = sending a Chat entry), added to `CONTEXT.md`; D20's `sendKey` reads `orderSlip` everywhere.
Size check: open=1 closed=9 waits=[] deliveries=1 modules=5 contract=y trend=-
- D27 accepted (user, 2026-12-02; closes K-seams): the ticket 02 DST drives **real SQLite** (`node:sqlite`, WAL) in a fresh temp folder per seed, not in-memory stand-ins (slice 1 journal: doubles hid a SQLite bug). Seams: `Clock`/`Ids`/`Random`/`Scheduler` (`modules/platform`); `CrashInjector.crossing(label)` (`sim/faults/crash.ts`) at named steps (`after-entry-commit`, `after-kitchen-write`, `before-mark`, …), crash = drop process objects and reopen the same files, then `wake()`; new ports `WaiterMailbox` (board.db letters) and `KitchenInbox` (`insertEvent` + `hasEvent`) with a `FaultyKitchenInbox` wrapper throwing `SQLITE_BUSY` for N tries on schedule; `LiveHub` spy for `waiter_status`. Fault matrix: crash at every step, kitchen lock bursts (< and ≥ 5 tries), repeated POST with the same Order slip, Retry clicked twice, lost wake. Oracles: INV-005..INV-009, PRG-002. Seed budget ~300 per run (model covers all orderings).
  **Cleanup required (user: "we must remember to clean up")**: every seed closes all `DatabaseSync` handles, then removes its temp folder (incl. `-wal`/`-shm`) in a `finally`, on pass and on failure; Windows refuses to delete open SQLite files, so close-before-remove is part of the contract. A failing seed is reproduced from its seed number, not from leftover files. Check: after the sweep, the sim temp root is empty (asserted by the sim).
Size check: open=0 closed=10 waits=[] deliveries=1 modules=5 contract=y trend=-
- D28 accepted (user, 2026-12-02; slicing rule for ticket 02): **DST faults are each issue's acceptance criteria**, not a last DST issue (slice 1's issue 04 shape found FB-3 late). Issue 1 is the tracer bullet: real-SQLite sim harness + cleanup (D27) + one end-to-end path (`@waiter` → mailbox → `kitchen.db` → "received"), AC = crash seeds pass INV-005/006/007 and the temp root is empty. Later issues each carry their own faults: Order slip → repeated POST seeds (INV-008); give-up + Retry → lock bursts ≥ 5 tries (INV-009, PRG-002); status label → `waiter_status` frames match letter state in every seed. Oracles are written red first from the model's rules and mutants, then made green.
  Flow: `oracle (red) → code → seeds green → issue closed`

## Ticket 02 Edges (confirmed by user, 2026-12-02)

- Callers and consumers: board web app `src/` (Order slip on POST, status label, Retry, `waiter_status` frame) — would change; `tkitchen notices` — filter `source='git'`, output unchanged; `tkitchen export` → aiNho — filter `source='git'`, `tkitchen.export/1` unchanged (no aiNho importer exists); rounds — meta type widens only; ticket 03's waiter — future reader of Waiter pings and extender of the status label. No other repo reads `kitchen.db` or `board.db`.
- Workload: a few pings a day, 1–5 friends (D2); mailbox holds a handful of letters; ping → "received" < 1 s normally, "not delivered" after ~15 s of failures (5 tries); `serve` round every 15 min holds `kitchen.db` well under a second.
- Setup and rollout: home PC runs board + serve together (two writers → WAL + `busy_timeout`, D19); work laptop localhost-only, `serve` may not run (pings still land); existing `kitchen.db` (`user_version = 1`, git rows) needs no migration (meta is JSON); existing slice-1 `board.db`: **upgrade in place** (D29).
- D29 accepted (user confirmed the recommendation, 2026-12-02): the board upgrades an existing slice-1 `board.db` in place: an idempotent step adds `order_slip TEXT` to `messages` (old rows NULL; unique index on `(card_id, author_id, order_slip)` where not NULL) and creates the new `waiter_delivery` table; no data is dropped. Proof: a test opens a slice-1-shaped `board.db` fixture, upgrades it, keeps its rows, and accepts a ping.

Model note (final): `model/waiter-board.mjs` composes slice 1 (`model.mjs`) and ticket 02 (`mailbox.mjs`) — ticket 02 runs once the board model is terminal; they share no state — so one `--ledger` run checks every promised id. `model.mjs` stays as-is for slice 1 trace conformance.
Final model check: PASS (43986 states, 9 INV, 2 PRG, mutants 11/11, ledger ids all modeled) — `node …/formal/cli.js .scratch/waiter-board/model/waiter-board.mjs --ledger .scratch/waiter-board/ledger.md --mutants .scratch/waiter-board/model/waiter-board-mutants.mjs`, exit 0, 2026-12-02

## Slice 2 cut: contracts settled at the cut (2026-12-02)

- D30 accepted (forced by D19 at the cut; reported to the user in the recap): **one SQLite connection must write the Chat entry and its letter**, so the letter table lives with the chat store. `SqliteChatStore` (`modules/chat/lib/adapters/sqlite-store.ts`) owns `waiter_delivery` (DDL + upgrade) and writes the letter inside `appendEntry`'s transaction when `mentionsWaiter` is true; it also implements the `WaiterMailbox` port. A new module `modules/waiter/` owns the pure parts: the `WaiterMailbox` and `KitchenInbox` contracts, `waiterPing()` / `waiterPingId()`, and the `Deliverer` (Clock + Scheduler + ports, no Node). `KitchenStore` implements `KitchenInbox`. Dependency direction: `chat → waiter` (types only), `waiter → triggers, cards, identities, platform`; `waiter` never imports `chat`. Rejected: `modules/waiter/` opening its own connection for the letter write (two connections cannot share one transaction; INV-006 would break).
- Contracts settled at the cut (no product change; record of what D19–D29 imply in code):
  - `Trigger = GitTrigger | BoardTrigger`, discriminated on `source: "git" | "board"`; `GitTrigger.meta: BaseMovedMeta`; `BoardTrigger.meta: WaiterPingMeta { cardId: string; entryId: string; seq: number }`. One parser `parseTriggerMeta(source, text)` in `modules/triggers`; an unknown source throws `bad event source`.
  - Waiter ping: `id = sha256("board-waiter\0" + cardId + "\0" + entryId)` hex; `source: "board"`; `threads: ["board:" + cardId]`; `actor: authorId` (`github:<id>`); `human: true`; `addressed: "direct"`; `at: entry.createdAt`; `text: entry.text`; `channel: null`; `url: null`; `machine: machineName()`; `meta: { cardId, entryId, seq }`.
  - Order slip: `POST /v1/cards/:id/messages` body `{ text, parentId?, orderSlip }`; `orderSlip` required, `/^[A-Za-z0-9_-]{8,64}$/`, else `400 { ok:false, error:"invalid orderSlip" }` with nothing written. Same `(card, author, orderSlip)` seen → `200 { ok:true, message }` with the saved entry (whatever the new text), no new row, no letter, no broadcast. First save → `201` as today.
  - Letter: `waiter_delivery(entry_id TEXT PRIMARY KEY REFERENCES messages(id), status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, delivered_at TEXT)`.
  - Deliverer: tries at 0, 1, 2, 4, 8 s (`maxTries = 5`, configurable for the trace run); a try is `inbox.insertEvent(ping)` then `mailbox.markDelivered`; a throw → `attempts + 1`, `due_at = now + backoff`, one `Scheduler.sleep` then `wake()`; on the 5th failure read `inbox.hasEvent(id)`: true → delivered, false → failed.
  - Retry: `POST /v1/cards/:id/messages/:entryId/waiter-retry` — member or owner; archived → 404; non-member → 403; no letter or letter not `failed` → `409 { ok:false, error:"not retryable" }` and nothing changes; else letter → `pending`, `attempts = 0`, `due_at = now`, `202 { ok:true, status:"sending" }`, `waiter_status` frame, `wake()`.
  - Wire: chat entry gains `waiter: null | { status: "sending" | "received" | "not_delivered" }` (pending → sending, delivered → received, failed → not_delivered) on POST, GET catch-up, and `message_created`; `LiveFrameKind` gains `"waiter_status"` `{ cardId, entryId, status }` to card members on every letter change.
  - `KitchenStore`: `PRAGMA journal_mode = WAL` and `busy_timeout = 5000` on open; `hasEvent(id): boolean`; `listTriggers(filter?: { source: "git" | "board" })`; `exportRowsAfter` and `ReadOnlyExportStore.rowsAfter` read `source = 'git'` only. `user_version` stays 1 (no DDL change in `kitchen.db`).

## Slice 2 Cutting Gate (2026-12-02)

- **Decision completeness**: PASS
  - D19 contract settled (ledger D19 + D30 + "Contracts settled at the cut": mailbox table, deliverer, wake points, WAL). D20 settled (Order slip shape, 400/200/201 rules). D21 settled (`Trigger` union, shared parser). D22 settled (git-only export reads). D23 settled (5 tries, backoff). D24 settled (hasEvent read, Retry route + 409 rule). D25 settled (wire field, frame). D26 done in `CONTEXT.md`. D27 settled (seams, faults, cleanup). D28 settled (AC rule). D29 settled (in-place upgrade). D30 settled (owner + dependency direction).
  - Formal: INV-005..INV-009, PRG-002 in `model/mailbox.mjs`; `Final model check: PASS (43986 states, 9 INV, 2 PRG, mutants 11/11, ledger ids all modeled)` recorded after the last decision (D29). D30 and the cut contracts change no state transition of the model (they place code, not behavior).
  - Deterministic seams: `Clock`, `Ids`, `Scheduler` (`modules/platform`), `CrashInjector` (`sim/faults/crash.ts`), `WaiterMailbox`, `KitchenInbox` (+ `FaultyKitchenInbox`), `LiveHub` spy.
- **Independence**: PASS (`ALLOW`)
  - Candidate scope: `modules/triggers/` (trigger.ts, store.ts), `modules/notices/lib/notices.ts`, `modules/export/` (export.ts, export-store.ts), `modules/rounds/lib/round.ts` (type only), new `modules/waiter/`, `modules/chat/` (contract, service, sqlite-store, web.ts), `modules/live/` (contract, web.ts), `modules/board-http/lib/adapters/chat-routes.ts`, `modules/cli/lib/adapters/run.ts`, `index.ts`, `src/` (board-api, app.tsx, chat UI), `sim/` (new waiter runner + sim file; `sim/doubles/sim-store.ts` type follow-through), `CONTEXT.md`, `README.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md`, `docs/MODULES.md` (module list).
  - Pending work: only `issues/06-hitl-live-github-and-tunnel-smoke.md` (open, HITL: a human run of real GitHub OAuth + Cloudflare tunnel on the home PC). It edits no code or config; it exercises sign-in and chat behavior this slice does not change (Order slip is additive; issue 06's chat steps still pass with the new web client). No other open issue in `.scratch/*/issues/`. Slice 1 issues 01–05 closed and indicated (`journal.md`). Zero code overlap.
  - Verdict: `ALLOW`. Base `F:/MyWork/tkitchen @ de43ae20848ba9c283ee81b5b7238faff62c45c9` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `README.md` from this session).

### Slice 2 proof requirements

- **D19 / D30** — Expected: a `@waiter` Chat entry makes exactly one Waiter ping in `kitchen.db`, with or without `serve`, across board crashes. Proof: `modules/waiter/tests/*`, `sim/waiter.sim.ts` crash seeds. Success: one `event` row with `source='board'` per entry; every saved entry has a letter. Slice: 2. Readiness: planned.
- **D20 / D29** — Expected: a repeated POST with the same Order slip saves one entry; a slice-1 `board.db` upgrades in place. Proof: chat tests + repeated-POST seeds + upgrade fixture test. Slice: 2. Readiness: planned.
- **D21 / D22** — Expected: `tkitchen notices` and `tkitchen export` output byte-identical with board rows present. Proof: notices/export tests with a mixed `kitchen.db` fixture. Slice: 2. Readiness: planned.
- **D23 / D24** — Expected: 5 failed tries → "not delivered" only when the kitchen lacks the ping; Retry re-queues the same letter. Proof: deliverer unit tests + lock-burst seeds + route tests. Slice: 2. Readiness: planned.
- **D25** — Expected: members see sending → received / not delivered live, and after catch-up. Proof: live-chat route tests, web-e2e, seeds comparing frames with letter state. Slice: 2. Readiness: planned.
- **Formal & DST (model+dst)** — INV-005 (one entry → at most one Trigger), INV-006 (entry never without its letter), INV-007 (delivered only after the kitchen has it), INV-008 (one Order slip → one entry), INV-009 (not delivered ⇒ kitchen lacks it), PRG-002 (a letter always ends delivered or failed). Model: `.scratch/waiter-board/model/mailbox.mjs` (753 states, 0 violations, 0 deadlocks; whole map `waiter-board.mjs` 43,986 states). Seams as above. Fault matrix: crash at every named step, kitchen lock bursts (< 5 and ≥ 5 tries), repeated POST with the same Order slip, Retry clicked twice, lost wake. Commands: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts`; replay `DST_SEED=<n>`; trace `DST_TRACE_OUT=<file>` (trace mode runs `maxTries = 2` and the model's bounds) then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/mailbox.mjs --trace <file>`. `/indicate` runs the wider sweep and promotes it to `.verification-skills/verify-tkitchen-formal/`.

Final model check (after the cut's ledger edits): PASS (43986 states, 9 INV, 2 PRG, mutants 11/11, ledger ids all modeled), exit 0, 2026-12-02.
Trek signal: READY_FOR_SLICE — slice 2 cut into issues 07–11 (gate ALLOW re-checked against final issue scope: no change to pending issue 06's scope).

## Plan runner alignment (2026-12-02)

- D31 accepted (user, 2026-12-02, in `my-home/docs/plan-runner/current-stack-plan.md`, commits `ea7ae3c` and `a0a057d`; closes "aiLau or a durable Pi, undecided" in the requirement, and K-context / K-reply in shape): the `@waiter` of a card is its **judge**. One fresh Pi session per judgment event, in the tkitchen host process through the Pi SDK, with store tools only (`next_actions`, `plan_load`, `chat_search`, `decide`). It reads the whole card chat word for word (digest past about 60k tokens), ends with one `decide` of typed moves, and keeps no memory: the store is the memory. One judge per card at a time (hold, compare-and-set); pings that arrive meanwhile batch into the next session. A crash mid-session re-judges the same pings; a unique Trigger index on the judgment row judges each ping once. Rejected: a durable owner per card (pi-durable), dropped in the plan's 5.1; aiLau. D4 stands: ticket 03 ships only `reply` (and possibly `escalate`). Ticket 03 rewritten to the questions the plan leaves open.

## Ticket: The waiter reads and replies
seeded-from: plans/03-waiter-reads-and-replies.md

Loaded by pick-flow -> trek -> draft-plan (Ticket mode), 2026-12-02/03. Gate answers (user): judge on the Claude subscription via claude-bridge (A-001 confirmed); hosts = this home machine + a second laptop, each its own board; pin Pi 1.7.0; pi-durable parked. Verification: `plans/03-waiter-reads-and-replies.verification.md` (NEEDS GRILL; F-001..F-033; fact-fixes applied in plan rounds 2 and 3, round-3 fixes F-011/013/023/027..033 applied after the second check, not re-verified). Verification profile: model+dst (unchanged).

Open (waits-on: user):
- D36 accepted (user, 2026-12-03; Option A): the waiter writes ordinary Chat entries. `ChatAuthorId = UserId | "waiter"`; rows `author_id = 'waiter'`, `author_login = 'waiter'`, no Order slip, `mentions_waiter = 0` always (INV-013); `appendWaiterEntry({ id, cardId, replyToId, text }) → { entry, inserted }`; `ChatService.postWaiterEntry` (one-level rule, refuses archived); `wireChatEntry` exported from chat; one `publishChatEntry` from the composition root used by the route (via `BoardServerOptions`) and the router. Rejected: B separate `waiter_reply` table (second chat list), C fake GitHub id (breaks the Board user rule). `CONTEXT.md` gains **Waiter reply**.
  Flow: `router → postWaiterEntry → messages(author waiter, no letter) → publishChatEntry → message_created → catch-up as usual`
- D33 accepted (user, 2026-12-03; Option A): judge state in `kitchen.db` through `KitchenStore` (v2 upgrade at board boot, busy 5000, `BEGIN IMMEDIATE` in the retry): `judge_hold(card_id PK, token, started_at)`, `judge_session(id PK, card_id, status running|applied|failed, moves, failure, session_file, tokens, started_at, deadline_at, ended_at, post_result posted|suppressed, posted_at)`, `ping_answer(trigger_id PK → event.id, card_id, state judging|judged|not_answered, session_id, reason)`. Judgment + `ping_answer` + judge Dispositions in one kitchen.db tx; reply to board.db through the D34 outbox. Rejected: B board.db (judged keyed by entry, Disposition in a second step, moves again for the plan runner).
  Flow: `decide → kitchen.db tx (session applied, ping judged, dispositions) → post reply (fixed id) → post_result posted | crash → restart → replay`
- D39 accepted (user, 2026-12-03; Option A, after "why limit a quick session?" was explained): one judge session per host at a time (`TKITCHEN_JUDGE_MAX_PARALLEL=1`, bridge state is process-wide, GROUND-020; raise only after the Step 1 overlap probe); 10 actual session starts per card per rolling hour (`TKITCHEN_JUDGE_MAX_PER_HOUR`, protects the Claude subscription quota from spam or loops in untrusted chat), over it → `not answered · waiter limit reached, try later` + Retry; 180 s absolute deadline (`TKITCHEN_JUDGE_TIMEOUT_S`) → `not answered · timed out`, late decide refused. Rejected: B no per-hour cap; C looser cap (both remain one env change away).
  Flow: `two cards ping → card 1 judged, card 2 waits in received → session ends → card 2 judged | 11th start in an hour → not answered + Retry | hang → 180 s → not answered`
- D45 accepted (user, 2026-12-03; Option A): one outcome per ping. `decide` must carry exactly one move per ping of the session, each `to` a different ping (`reply` or `escalate`); a ping that is itself a reply is answered in the same one-level thread, starting `@<ping author login>`; same questions may get a short "see above". Rejected: B one shared answer under the newest ping (labels say replied with no answer under them).
  Flow: `Alice ping + Bob ping batched → decide [reply to Alice, reply to Bob] → one line under each → both labels replied`
- D46 accepted (user, 2026-12-03; Option B, with a clarification): slice 3 is accepted on **this machine**. User: "both hosts" means one place hosts tkitchen and the board at a time; the user may instead run the host and the board on the second laptop, which then hosts both. So the laptop is the same setup on another machine, not a second live host: a follow-up wayfinder ticket (05) covers running the host + board + judge there. README host setup is still written in this slice. Step 7 = real answer on this machine, plus `not answered · no waiter on this host` with the login removed. A-002 moves to ticket 05. Rejected: A acceptance on both machines in this slice.
  Flow: `this machine: @waiter → real answer (slice 3) | laptop: later, ticket 05: same README setup → host + board + judge there`

Accepted as recommended (choice; listed in the walkthrough so the user can change any in one reply):
- D32 accepted (recommended): moves `reply` + `escalate`; escalate tags the owner via `IdentityStore.getUser(ownerId)`, "Host owner" untagged if never signed in (F-025). Alt: reply only.
- D34 accepted (recommended): outbox on `judge_session` (commit → idempotent post with `waiterReplyId` → `post_result`), scheduled retry, start-up replay (F-007). Alt: general `effect` queue.
- D35 accepted (recommended): `JudgeRouter`, non-throwing `notify()` from the Deliverer, async slots, wake points, no polling (F-008). Alt: polling; serve-run router.
- D37 accepted (recommended): statuses `thinking | replied | not_answered` + reason; projection in `board.db` with never-reset `waiter_rev`; `replied` only after posting; Retry branches `sending` / `received` (F-005, F-011, F-012, F-027). Alt: auto model retries; escalate on failure.
- D38 accepted (recommended): judge Disposition per ping with meta `{ judgmentId, tokens, sessionFile }` (the ticket's three fields, F-003), per-consumer parser, read-side git filter for notices (F-020). Alt: tokens only on the session row.
- D40 accepted (recommended; pin and subscription confirmed by user): Pi 1.7.0 + typebox 1.3.27 exact, imports only in `modules/judge/lib/adapters/`, bare loader with `TKITCHEN_JUDGE_EXTENSIONS`, required explicit `TKITCHEN_JUDGE_MODEL` (fail closed, F-014), `bindExtensions({})`, Step 1 proves the only upstream tool is `decide` (F-015, F-031); transcripts kept in `~/.tkitchen/sessions/judge/` like chat (map: D17, F-018). Alt: Pi default loader; `pi -p`.
- D41 accepted (recommended): only tool `decide`; nudge once; second `decide` ignored. Alt: stub `next_actions`.
- D42 accepted (recommended): whole chat word for word, no truncation; too long → `not answered · chat too long` (F-002, keeps the request's "whole chat"). Alt: drop oldest threads.
- D43 accepted (recommended): coupled mailbox+judge model, scripted-judge DST on real SQLite, issue-level seeds (F-021). Alt: sequential composition.
- D44 accepted (recommended): `runner.check()` at start; NotReady → `not answered · no waiter on this host`. Alt: refuse to start the board.
- D47 accepted (recommended): `FileLock` gains a file name; board takes `board.lock` (F-009, F-030). Alt: leases with fencing.
- D48 accepted (recommended): archived cards not judged; running session aborted; committed judgment `suppressed` (F-029). Alt: post into the archived card.

Assumptions: A-001 confirmed (user). A-002 (second laptop can get Pi, my-pi, login) waits on D46. A-003 (bridge loads under a bare SDK session on Pi 1.7.0; my-pi built against 1.5.2) is a Step 1 probe; failure returns to the user.

Invariants (ticket 03):
- INV-010 (D33): a Waiter ping is judged at most once, and a judged ping stays judged. — Harm: the waiter answers the same ping twice. — Model: `judge.mjs invariants["INV-010"]`
- INV-011 (D33, D35, D39, D47): at most one judge session runs per card, and while an aborted session still runs upstream no other session starts on the host. — Harm: two answers race, or two bridge sessions overlap. — Model: `judge.mjs invariants["INV-011"]`
- INV-012 (D34): each judgment move posts at most one Chat entry across crashes, retries and re-posts. — Harm: duplicate waiter replies. — Model: `judge.mjs invariants["INV-012"]`
- INV-013 (D36): a waiter-authored Chat entry never has a mailbox letter. — Harm: the waiter pings itself in a loop. — Model: `judge.mjs invariants["INV-013"]`
- INV-014 (D34, D37): a ping labelled replied has a judged ping_answer and its reply entry in board.db. — Harm: the label says answered but no answer shows. — Model: `judge.mjs invariants["INV-014"]`
- INV-015 (D33, D39, D41): a decide after the deadline or after the hold moved changes nothing. — Harm: a late answer lands after not answered. — Model: `judge.mjs invariants["INV-015"]`
- PRG-003 (D34, D35, D37, D39): while the board runs, every ping on a live card can still end replied or not answered (model: reachability; DST: quiescence oracle for lost timers and wakes). — Harm: a ping thinks forever. — Model: `judge.mjs progress["PRG-003"]`

deliveries: 1 (slice 3: the reply-only judge)
modules: 10 (judge new; chat, waiter, triggers, notices, live, board-http, cli, identities, lock) + src, sim, scripts
contract: y (ChatEntry author, waiter status wire, Retry body, Disposition union, kitchen.db v2, board.db columns, `tkitchen board` lock)
Size check: open=5 closed=12 waits=[] deliveries=1 modules=10 contract=y trend==
Size check: open=4 closed=13 waits=[] deliveries=1 modules=10 contract=y trend=-
Size check: open=3 closed=14 waits=[] deliveries=1 modules=10 contract=y trend=-
Size check: open=2 closed=15 waits=[] deliveries=1 modules=10 contract=y trend=-
Size check: open=1 closed=16 waits=[] deliveries=1 modules=10 contract=y trend=-
Size check: open=0 closed=17 waits=[] deliveries=1 modules=10 contract=y trend=-

Model (ticket 03): `model/judge.mjs` (two pings on one card arriving at any time, hold + token, batching, decide fence with deadline, outbox post/mark, crash + start recovery, cap, Retry) + `judge-mutants.mjs`. `waiter-board.mjs` now sequences board → mailbox → judge with sealing (each terminal part replaced by SEALED before the next starts).
Model check (judge alone): PASS (1800 states, 4320 transitions, max depth 13), INV-010..015, PRG-003; mutants 7/7 killed, 2026-12-03.
Final model check: PASS (2923 states, 15 INV, 3 PRG, mutants 18/18, ledger ids all modeled), exit 0, 2026-12-03 — `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/waiter-board.mjs --ledger .scratch/waiter-board/ledger.md --mutants .scratch/waiter-board/model/waiter-board-mutants.mjs`

## Ticket 03 Edges (confirmed by user, 2026-12-03)

- Callers and consumers: board web app `src/` (waiter author badge, statuses `thinking | replied | not_answered` + reason + rev, Retry `received`) — would change; `tkitchen notices` — reads git Dispositions only, output unchanged; `tkitchen export` — unchanged (git only); the plan runner trek (`.scratch/plan-runner/`) later extends `modules/judge`. No other repo reads `kitchen.db` or `board.db`.
- Workload: a few pings a day, 1–5 friends; chats up to ~43k tokens; answer in ~10–60 s (Step 1 measures); ≤10 judge sessions per card per hour, one at a time per host.
- Setup and rollout: this machine only (D46), my-pi at `F:\MyWork\my-pi`, Claude logged in through claude-bridge; existing `kitchen.db` (v1) and `board.db` upgrade in place; `TKITCHEN_JUDGE_MODEL`, `TKITCHEN_JUDGE_EXTENSIONS` in `.env`; every process on the host runs the new build (older `notices` breaks on judge Dispositions).

Ticket outcome (user confirmed the walkthrough, edges and every recommended choice, 2026-12-03, after D32/D34/D35 were re-explained): TICKET_RESOLVED — The waiter reads and replies. Decisions D32–D48 accepted; INV-010..INV-015, PRG-003; Verification profile: model+dst. Plan `plans/03-waiter-reads-and-replies.md` consumed.

Verification round 3 (2026-12-03): F-011, F-013, F-023, F-027..F-033 resolved. F-034..F-036 (model weaker than the plan) fixed in `judge.mjs`: clock step `deadlinePasses` + deadline fence in `applyJudgment`, host slot held until an aborted session is idle (INV-011 strengthened), archive while judging + suppressed outbox, outbox busy + retry timer, judgedEver (INV-010), PRG-003 labelled reachability with a DST quiescence oracle. F-037 (30 s attributed to the Deliverer) and the D46 wording fixed in the plan. F-022: graph acyclic; root labels were used only to pick the questions and are moot now that every entry is accepted.
Model check (judge alone, after F-034..F-036): PASS (8724 states, 20992 transitions, max depth 16), INV-010..015, PRG-003; mutants 9/9 killed, 2026-12-03.
Final model check: PASS (9847 states, 15 INV, 3 PRG, mutants 20/20, ledger ids all modeled), exit 0, 2026-12-03 — same command as above.

## Slice 3 Cutting Gate (2026-12-03)

- **Decision completeness**: PASS
  - D32 contract settled (`JudgeMove` union `reply | escalate`, owner lookup via `IdentityStore.getUser(ownerId)`, `"Host owner: <reason>"` fallback).
  - D33 contract settled (`kitchen.db` `user_version` 1 → 2 under `BEGIN IMMEDIATE` + busy 5000, tables `judge_hold`, `judge_session`, `ping_answer`, `JudgeStore` methods on `KitchenStore`).
  - D34 contract settled (outbox on `judge_session`, fixed `waiterReplyId(sessionId, moveIndex)`, scheduled retry 1/2/4/8/30 s, start-up replay, `"suppressed"` on archived).
  - D35 contract settled (`JudgeRouter` wake points 1–5, non-throwing `notify()`, per-card batching, slot ownership, no polling).
  - D36 contract settled (`ChatAuthorId = UserId | "waiter"`, `appendWaiterEntry`, `ChatService.postWaiterEntry`, `wireChatEntry` in `modules/chat`, shared `publishChatEntry` via `BoardServerOptions`, `CONTEXT.md` **Waiter reply**, shadcn `Badge`).
  - D37 contract settled (`WaiterLabel { status, reason?, rev }`, `waiter_delivery` columns `answer`/`answer_reason`/`waiter_rev` in-place upgrade, never-reset rev, higher-rev browser merge, Retry branches `202 sending` / `202 received` / `409`).
  - D38 contract settled (`Disposition = NoticeDisposition | JudgeDisposition`, `parseDispositionMeta` per consumer, `listDispositions(filter?)`, `getHistory` git-only at SQL read).
  - D39 contract settled (`TKITCHEN_JUDGE_MAX_PARALLEL=1`, `TKITCHEN_JUDGE_MAX_PER_HOUR=10`, `TKITCHEN_JUDGE_TIMEOUT_S=180`, deadline fail-then-abort, host slot held until idle / 10 s grace, `applyJudgment` deadline fence, 5 s shutdown drain + `abandonRunning`).
  - D40 contract settled (Pi `1.7.0` + `typebox` `1.3.27` exact pins, imports only in `modules/judge/lib/adapters/`, bare loader + `TKITCHEN_JUDGE_EXTENSIONS`, required `TKITCHEN_JUDGE_MODEL`, `bindExtensions({})`, `check()` without prompt, transcripts in `<kitchenHome>/sessions/judge/`).
  - D41 contract settled (`decide` only tool, `validateMoves`, invalid returns error, 1 nudge then `no-decide`, second valid `decide` ignored, abort settles only when idle).
  - D42 contract settled (`buildJudgePrompt` fixed order, whole chat wrapped as untrusted data, no truncation, chars/4 > contextWindow - 20k → `not_answered`).
  - D43 contract settled (coupled `model/judge.mjs` + `waiter-board.mjs`, real-SQLite `sim/judge.sim.ts` with `ScriptedJudgeRunner`, 5 crash points, `SQLITE_BUSY` bursts, per-issue seeds, `DST_TRACE_OUT` conformance).
  - D44 contract settled (`runner.check()` at start, NotReady log + `no waiter on this host`, Retry re-checks).
  - D45 contract settled (one move per ping in batch, reply-to-reply flattened with `@<ping author login>`).
  - D46 contract settled (accepted on this machine; `README.md` host setup; second laptop in wayfinder ticket 05).
  - D47 contract settled (`FileLock` optional file name, `tkitchen board` takes `board.lock`).
  - D48 contract settled (archived cards skipped, running session aborted via `cardArchived`, committed unposted judgment `suppressed`, `postWaiterEntry` refuses archived).
  - Formal: INV-010..INV-015, PRG-003 in `model/judge.mjs`; `Final model check: PASS (9847 states, 15 INV, 3 PRG, mutants 20/20, ledger ids all modeled)` recorded after the last decision (D48).
  - Deterministic seams: `Clock`, `Ids`, `Scheduler` (`modules/platform`), `CrashInjector` (`sim/faults/crash.ts`), `JudgeStore` (real `KitchenStore` SQLite), `JudgeRunner` (`ScriptedJudgeRunner`), `JudgeReplies` (+ `BusyReplies` fault), `JudgeLabels`, `JudgeCards`, `JudgeChat`, `JudgeOwner`.
- **Independence**: PASS (`ALLOW`)
  - Candidate scope: `package.json` / `package-lock.json`, new `modules/judge/` (`lib/contract.ts`, `lib/moves.ts`, `lib/prompt.ts`, `lib/reply-id.ts`, `lib/router.ts`, `lib/guide.md`, `lib/adapters/pi-judge.ts`, `index.ts`, `adapters.ts`, `tests/`), `modules/triggers/` (`disposition.ts`, `judge-rows.ts`, `store.ts`, `index.ts`, `tests/`), `modules/notices/` (`notices.ts`, `tests/`), `modules/rounds/lib/round.ts` (type), `modules/chat/` (`contract.ts`, `service.ts`, `wire.ts`, `sqlite-store.ts`, `web.ts`, `index.ts`, `tests/`), `modules/waiter/lib/status.ts`, `modules/live/web.ts`, `modules/lock/lib/adapters/lock-file.ts`, `modules/board-http/` (`contract.ts`, `server.ts`, `chat-routes.ts`, `card-routes.ts`, `tests/`), `modules/cli/` (`run.ts`, `adapters.ts`, `tests/`), root `index.ts`, `docs/MODULES.md`, `src/` (`app.tsx`, `lib/board-state.ts`, `lib/board-api.ts`, `components/card-chat-panel.tsx`), `sim/` (`judge.sim.ts`, `runner/judge-runner.ts`, `doubles/sim-store.ts`, `doubles/sim-board-stores.ts`, `faults/crash.ts`, `faults/kitchen-faults.ts`, `runner/waiter-runner.ts`), `scripts/judge-probe.ts`, `CONTEXT.md`, `README.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md`.
  - Pending work: only `issues/06-hitl-live-github-and-tunnel-smoke.md` (open, HITL: live GitHub OAuth + Cloudflare tunnel smoke on home PC; edits no code or config; slice 3 is additive to sign-in and chat). Slice 1 (01–05) and Slice 2 (07–11) are closed and indicated (`journal.md`). No other open issues in `.scratch/*/issues/`. Zero code overlap.
  - Verdict: `ALLOW`. Base `F:/MyWork/tkitchen @ ab279b0` (uncommitted: `.scratch/waiter-board/*`, `CONTEXT.md`, `.verification-skills/verify-tkitchen/features/waiter-board.md` from this trek session).

### Slice 3 proof requirements

- **D40 / D39 probe** — Expected: Pi 1.7.0 + `typebox` 1.3.27 pinned; SDK imports only in `modules/judge/lib/adapters/`; bare session resolves `claude-bridge-2/claude-opus-5-5` with `decide` as the only tool on both sides; `check()` reports ready/not-ready without a prompt. Proof: `scripts/judge-probe.ts` + ledger probe numbers + `git grep` + `npm run seams`. Slice: 3 (issues 12, 20). Readiness: planned.
- **D33 / D38 / D47** — Expected: `kitchen.db` upgrades v1 → v2 in place (including two concurrent processes), hold CAS + fenced `applyJudgment` + recovery hold INV-010/INV-015, `tkitchen notices` is byte-identical with judge Dispositions, second `tkitchen board` exits 1 via `board.lock`. Proof: `modules/triggers/tests/judge-upgrade.test.ts`, `modules/judge/tests/judge-store.test.ts`, `modules/notices/tests/history-git-only.test.ts`, `modules/cli/tests/board-lock.test.ts`. Slice: 3 (issue 13). Readiness: planned. Contract amendment (captain-approved at the fix-qa13 review, no lint change): `JudgeSessionRow.postResult` is named `postOutcome`, values `'posted' | 'suppressed' | null` unchanged (SQL column stays `post_result`); later issues (16, 19) must use `postOutcome`.
- **D36 / D48 (chat)** — Expected: waiter entries save idempotently with `author_id = 'waiter'`, no letter (INV-013), one-level reply flattening, archived refusal, shared `publishChatEntry` fan-out, and `waiter` badge in UI without treating `waiter` as a member. Proof: `modules/chat/tests/waiter-reply.test.ts`, `modules/board-http/tests/waiter-reply-live.test.ts`, `modules/board-http/tests/web-e2e.test.ts`. Slice: 3 (issues 14, 18). Readiness: planned.
- **D37** — Expected: slice-2 `board.db` gains `answer`/`answer_reason`/`waiter_rev` in place; `waiter_rev` rises on every change and never resets; stale GET cannot undo a newer frame; Retry branches `sending` / `received` / `409`; UI renders all labels, reasons, and Retry. Proof: `modules/chat/tests/waiter-label.test.ts`, `modules/board-http/tests/waiter-label-wire.test.ts`, `modules/board-http/tests/waiter-ping.test.ts`, `modules/board-http/tests/web-e2e.test.ts`, `src/lib/board-state.test.ts`, `sim/waiter.sim.ts`. Slice: 3 (issues 15, 18, 19). Readiness: planned.
- **D32 / D34 / D35 / D39 / D42 / D44 / D45 / D48 (router & live)** — Expected: pings wake `JudgeRouter`, batch per card behind the hold and host slot, build full-chat prompt (or mark too-long), validate one move per ping (`reply`/`escalate`), post replies through the outbox before projecting `replied`, handle errors/deadlines/archive/Retry/NotReady/shutdown, and run live in `tkitchen board`. Proof: `modules/judge/tests/moves.test.ts`, `prompt.test.ts`, `router.test.ts`, `router-faults.test.ts`, `modules/cli/tests/board-judge.test.ts`, `modules/board-http/tests/web-e2e.test.ts`, `sim/judge.sim.ts`. Slice: 3 (issues 16, 17, 19). Readiness: planned.
- **D41 / D46** — Expected: `PiJudgeRunner` validates `decide`, nudges once on missing `decide`, ignores second valid `decide`, settles abort only when idle; `README.md` documents host setup; hands-on smoke passes on this machine. Proof: `modules/judge/tests/pi-judge.test.ts`, `scripts/judge-probe.ts`, `README.md`, HITL issue 21. Slice: 3 (issues 20, 21). Readiness: planned.
- **Formal & DST (model+dst)** — INV-010 (ping judged ≤ 1 and stays judged), INV-011 (≤ 1 live session per card and host slot held while aborted session still runs), INV-012 (≤ 1 Chat entry per move across crashes/retries), INV-013 (waiter entry never has a letter), INV-014 (`replied` ⇒ judged + reply in `board.db`), INV-015 (late `decide` after deadline or moved hold changes nothing), PRG-003 (every ping on a live card reaches `replied` or `not_answered`). Model: `.scratch/waiter-board/model/judge.mjs` (8,724 states, 0 violations, 0 deadlocks; whole map `waiter-board.mjs` 9,847 states, 20/20 mutants killed). Seams as above. Fault matrix: 5 crash points (`after-hold`, `after-session-start`, `after-judgment-commit`, `after-reply-post`, `before-mark-posted`), `SQLITE_BUSY` bursts on outbox, mid-session pings, error/no-decide, deadline expiry + deadline-before-timer, late decide after abort, per-card cap + Retry inside window, archive before/during/after judging, NotReady → Ready Retry, graceful `stop()`. Commands: `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts`; replay `DST_SEED=<n>`; trace `DST_SEED=7 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-judge.jsonl npx vitest run --config vitest.sim.config.ts sim/judge.sim.ts` then `node F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/judge.mjs --trace .scratch/waiter-board/model/dst-trace-judge.jsonl`. `/indicate` runs the wider sweep and promotes it into `.verification-skills/verify-waiter-board-formal/`.

Final model check (after the cut's ledger edits): PASS (9847 states, 15 INV, 3 PRG, mutants 20/20, ledger ids all modeled), exit 0, 2026-12-03.
Trek signal: READY_FOR_SLICE — slice 3 cut into issues 12–21 (gate ALLOW re-checked against final issue scope: no change to pending issue 06's scope).

## Slice 3 probe (issue 12)

Run on this machine (C:/GitRepos/worktrees/tkitchen/tstack-1e22864e, Node v22.22.1, 2026-12-03) with `TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-sonnet-5-5` and `TKITCHEN_JUDGE_EXTENSIONS` joining my-pi''s account extension and pi-claude-bridge''s `src/index.ts` (values kept in the gitignored `.env`, not in committed code). Command: `node --env-file-if-exists=.env scripts/judge-probe.ts`. The model is `claude-sonnet-5-5` on the user's confirmation (the ticket named opus; the switch is env-only, no provider change). A-003 holds: my-pi''s code, built against Pi 1.5.2, ran under the pinned Pi SDK 1.7.0 and resolved the bridge clone.

- Resolved provider and model: provider `claude-bridge-2`, model `claude-sonnet-5-5` (the bridge serves it as `claude-sonnet-5-5[1m]`). No other provider was configured or tried.
- Context window reported for the model: 1000000.
- `getActiveToolNames()`: `["decide"]` on every session (small, large, overlap).
- Tool names Claude Code receives through the bridge: `["decide"]` — the bridge log shows `tools=1` on each fresh query, Claude Code ran with `tools: []` for built-ins, and the only MCP tool called was `decide` (server `custom-tools`). No `mcp__*` tool was called by the model and no built-in ran.
- Claude Code setting sources: yes, it loads setting sources. The provider path leaves `settingSources` at Claude Code''s default, and the Claude Code debug log shows it watching the user setting file `C:\Users\920287\.claude-personal\settings.json` (plus looking for a project `.claude/settings.json` under the kitchen home, which does not exist). CLAUDE.md / AGENTS.md content files are excluded by the bridge, but settings files are read.
- How `check()` reads bridge readiness without a prompt (the choice recorded for this probe): it opens one in-memory Pi session (SessionManager.inMemory, so no session file is written), binds extensions, resolves the model in the session''s model runtime, then reads the bridge profile for that provider from Pi''s agent-dir `claude-profiles.json` (legacy `~/.claude` / `~/.claude-personal` defaults when the file is absent, `CLAUDE_PROFILE_<n>_DIR` overrides honoured) and treats the profile as ready when its config dir holds `.credentials.json` or a `.claude.json` with an identity (`emailAddress` or `oauthAccount`). No prompt is sent.
- `check()` with the login present: `{ ready: true, model: "claude-bridge-2/claude-sonnet-5-5", contextWindow: 1000000 }`.
- `check()` with the bridge profile unavailable (profile dir pointed at an empty folder): `{ ready: false, reason: "Claude bridge profile for claude-bridge-2 is not logged in (...); log in with CLAUDE_CONFIG_DIR set to that folder (claude auth login)" }`.
- `check()` with `TKITCHEN_JUDGE_MODEL` unset: `{ ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" }`.
- No session file is written during `check()`: the `<kitchenHome>/sessions/judge/` listing was byte-identical before and after all three checks.
- Timings on a 3-entry chat (includes session start and extension load; the model called `decide` before producing any text, so first text is its closing text after the tool call): first valid `decide` at 3576 ms, first text at 4661 ms, settled (final reply) at 4814 ms; tokens (session total) 5704; one valid `decide` reply to ping 2.
- Timings on a ~43k-token chat (172703 prompt chars, about 43k tokens at chars/4): first valid `decide` at 3936 ms, first text at 5201 ms, settled at 5321 ms; tokens (session total, both turns) 111152; one valid `decide` reply.
- Overlap result (D39): two sessions in one process, the first (large chat) aborted mid-run while the second (3-entry chat) was running — the second still finished with a valid `decide` reply, and the aborted one settled as `aborted` about 2.4 s after the abort (settled at 2419 ms). The overlap probe passes, so `TKITCHEN_JUDGE_MAX_PARALLEL` could be raised on this evidence, but per the issue the default stays 1 in this issue; raising it is a later decision.
- Session transcripts were written under `<kitchenHome>/sessions/judge/` for the runs (none for the checks).
- One contract deviation, forced by the repo gate: the run outcome type is named `JudgeOutcome`, not `JudgeResult`. `design/context-terms` forbids "result" (a `CONTEXT.md` _Avoid_ word for Disposition) and the lint ratchet refuses to raise the baseline for a rule already on at the merge base ("fix the code instead"), so the gate cannot stay green with the ticket's literal name. The shape is otherwise exactly the ticket's contract; downstream issues should import `JudgeOutcome`.

## Ticket 06: A card shows its Work DAG (started 2026-12-04)

Loaded by pick-flow -> trek (user: "move work-dag-plan.md to wayfinder and resolve it there"). Graduated from Parked ideas with ticket 07 (the producer). Grilling ahead: slice 3 (issues 12–21) is still open and touches `card-chat-panel.tsx`, `modules/live/web.ts`, `modules/board-http/`; its open issues are projection context, and the cut waits for the cutting gate. Verification profile: model+dst (map-wide; task states, readiness promotion, live catch-up and access cut-off are stateful).

Open:
- K-dag-source open, waits-on: user. Own `modules/work-dag/` store in `board.db`, or a read model over the plan runner's work rows (missing in code), behind one read port.
- K-dag-runs open, waits-on: user. One run per card, or history with the latest shown (plan runner open decision 5).
- K-dag-states open, waits-on: user. Task statuses, who promotes `waiting → ready`, cycle guard.
- K-dag-write-placeholder open, waits-on: user. Placeholder for ticket 07: write port shape, no caller in this slice.
- K-dag-access open, waits-on: repo. Members read-only; kick, Close sharing, archive as D14/D17.
- K-dag-live open, waits-on: user. `work_dag_updated` snapshot or delta; catch-up on reconnect (D16 `?after=<seq>` or a rev like D37's `waiter_rev`).
- K-dag-ui open, waits-on: user. Variant B only with a run; `CardItem` pill; task click → diff (lean: park).
deliveries: 1
modules: 4 (new work-dag, live, board-http, src web app)
contract: y (new board.db tables, HTTP routes, live frame)
- 2026-12-04 (user): ticket 06 deferred before its first question ("maybe this can be later"); unclaimed. Open entries above stay open. Next: bring the plan runner's plans, steps and work rows onto this map.

## Plan runner on this map (2026-12-04)

- D49 accepted (user, 2026-12-04): "moving up to 2, 3, 4, 5 by order - so we can have a fullset work able to dashboard - the container spike can be later - the 1 judge is being build". The plan runner's phases 2 (plan store and brain), 3 (CLI, router, dispatcher), 4 (guides and planning loop) and 5 (board UI) are charted on this map as tickets 08, 09, 10, 11, each blocked by the one before (user order). Phase 0 (container spike) waits in Not yet specified; this machine has no Docker (`docker: command not found`, 2026-12-04). Phase 1 is slice 3, in implementation. Supersedes the map note that the plan runner is "its own trek in `.scratch/plan-runner/`". The Work DAG (06, 07) waits on 09. D4 (reply-only waiter) stands until ticket 10 changes it.

## Ticket 08: A card holds a plan (started 2026-12-04)

Loaded by pick-flow -> trek. Source: plan runner 4.2, 4.3, 4.4 (moves), phase 2; Mimer patterns from `my-home/docs/techlunch-mimer/01-mimer-explained.md` §5–8, §15. Grilling ahead: slice 3 (issues 12–21, all `status: open`, commits for 12, 13, 20) builds `kitchen.db` v2 and `modules/judge`; open issues are projection context, cut waits for the gate. Verification profile: model+dst (plan and step state machines, base-revision conflicts, holds with version checks).

Open:
- K-plan-card resolved → D52, D61 (Q2). Was: One plan per card (`card_id` unique) vs several over time (`replan` opens a new plan on the same card); who starts a plan (judge on `@waiter`, Host owner button, implicit per card).
- K-plan-store resolved → D50, D51, D67 (Q1, Q3). Was: `modules/plans` own SQLite adapter in `kitchen.db` (v3) and how it meets slice 3's `judge_hold` / `judge_session` / `ping_answer` (plan runner `plan.judge_hold`, `judgment`).
- K-plan-states resolved → D53, D54 (Q4, Q6, Q12). Was: Mimer's five statuses with one approver (Host owner, D13); Skipped kept or dropped; NotReady force.
- K-plan-revisions resolved → D55, D56 (Q9). Was: Whole-snapshot revision, canonical SHA-256 hash, base-revision conflict, same-hash no-op (Mimer §6) — likely a default.
- K-plan-steps resolved → D57 (Q12). Was: Step states (Mimer §8) trimmed for phase 2; step keys; dependency cycle guard; who may hold a step.
- K-plan-brain resolved → D59, D60 (Q10, Q13). Was: `nextActions` output shape and "taken by"; how `decide` validates against it; mechanical vs judge split (4.3).
- K-plan-visible resolved → D62 (Q7). Was: What a person can see or do in this slice (tests only, or a read-only `tkitchen plan show`).
- K-plan-placeholders resolved → D63 (Q8). Was: Work table shape for ticket 09; read model for ticket 11.
deliveries: 1
modules: 3 (new plans, triggers store upgrade, judge contract)
contract: y (new kitchen.db tables and upgrade)

Ticket 08 decisions (full text: `plans/08-a-card-holds-a-plan.md` → Decisions):
- D50 accepted (user, 2026-12-04; Q1 a): `modules/plans` keeps its tables in `kitchen.db` through its own `SqlitePlanStore` connection and its own `plan_schema` row; `KitchenStore` and `user_version` untouched. Ticket 10 decides how a judgment and its plan moves share one transaction.
- D51 accepted (user, 2026-12-04; Q3 a): no `plan.judge_hold`, no `judgment`; slice 3's `judge_hold`, `judge_session`, `ping_answer` stay the judge's hold and record.
- D52 accepted (user, 2026-12-04; Q2 a, "a card can have no plan — a pure question or a small bug fix stays chat"): a plan is optional; at most one plan per card that is neither `closed` nor `skipped`; ended plans stay readable.
- D53 accepted (user, 2026-12-04; Q4 b, "if the plan is being created and then the user decides it should be skipped, it should be skipped"): statuses `draft`, `pending_approval`, `approved`, `skipped`, `closed`; skip by the owner, from `draft`, with a reason; Mimer's arrows and guards otherwise (Q12 deviations).
- D54 recorded (assumed Q6): the Host owner is the one approver, one approval (map D13).
- D55, D56 recorded (precedent, Mimer §6, §8): whole-snapshot revisions with a canonical SHA-256 hash, base check, same-hash no-op; step definitions per revision, keys `^[a-z0-9]+(-[a-z0-9]+)*$`, dependencies exist and are acyclic.
- D57 recorded (precedent, Mimer §8; Q12): eight step states and arrows, no self review, three verdicts per round (PR feedback resets the round), three agent releases fail a step, `awaiting_merge` settles a dependency, every write checks and bumps a version.
- D58 accepted (user, 2026-12-04; Q5 a): the owner answers, or the judge records a card member's chat answer with the member as answerer; an assumption counts as answered until the owner replaces it.
- D59 recorded (precedent, Mimer §16; Q10): one validation per revision and session; three consecutive `not_ready` give the owner `decide_escalation`.
- D60 recorded (precedent, Mimer §15, plan runner 4.3; Q13): `nextActions` is the to-do list with `takenBy`; one predicate `isLegal`; `checkMoves` checks a judge's moves in sequence, all or none.
- D61 recorded (invisible): `Actor` = owner | judge (with `onBehalfOf`) | router | agent; open by owner or judge.
- D62 recorded (assumed Q7): no runtime caller or `run.ts` wiring in this slice.
- D63 recorded (assumed Q8): placeholders `plan_work` (no writer) and `PlanStore.view(cardId)` → `PlanView`.
- D64 recorded (assumed Q11): proof model+dst — `model/plans.mjs` in `waiter-board.mjs`, `sim/plans.sim.ts` on real SQLite with crash points.
- D65, D66, D67 recorded (code): clock and ids from the caller; `plan_` table names and no glossary-avoided words; no edit to `modules/triggers` or `modules/judge`.

Ticket 08 invariants:
- INV-016 (D50, D55): a save on a stale base revision changes nothing. — Harm: a planner's revision silently overwrites one it never saw. — Model: `plans.mjs invariants["INV-016"]`
- INV-017 (D60): every action the brain lists can be carried out by its taker, and the router acts only on listed actions. — Harm: the router, the judge and the board disagree on what may happen. — Model: `plans.mjs invariants["INV-017"]`
- INV-018 (D55, D57): no save changes or deletes a `plan_step_run` row. — Harm: finished steps reset after a revision. — Model: `plans.mjs invariants["INV-018"]`
- INV-019 (D52): a card never has two plans that are neither closed nor skipped. — Harm: the judge and the router act on different plans of one card. — Model: `plans.mjs invariants["INV-019"]`
- INV-020 (D57, D59): no session verifies a revision it wrote or reviews a step it implemented. — Harm: fresh eyes are lost. — Model: `plans.mjs invariants["INV-020"]`
- INV-021 (D57): a step update with a stale version changes nothing. — Harm: two agents both think they hold the step. — Model: `plans.mjs invariants["INV-021"]`
- INV-022 (D53): a plan in approved has `approved_rev = current_rev`. — Harm: work starts from a revision nobody approved. — Model: `plans.mjs invariants["INV-022"]`
- PRG-004 (D57, D60): while a plan is approved and handed over, every handed-over step can still reach done (model: reachability; DST: drive to-do actions to `closed`). — Harm: a step of an approved plan gets stuck. — Model: `plans.mjs progress["PRG-004"]`

Model note (ticket 08): `plans.mjs` has two parts, run in turn inside `waiter-board.mjs` — `planning` (open, stale saves by two judge sessions, one question, verify, escalation, submit, approve, reject, skip, close, hand-over) and `running` (from a handed-over plan: steps s0 → s1, implement, review, verdicts, PR feedback, merge, release, fail, retry, versions, and a newer revision saved beside the running steps). One model with both blew past 400 000 states; the split loses only stale saves during execution, which the DST sim covers. Bounds stand in for Mimer's three (releases, verdicts, not-ready streak = 2).

Model composer fix (ticket 08, 2026-12-04): sequencing the two plan parts exposed two holes in `waiter-board.mjs`'s `sequence`. (1) Parts promising the same id overwrote each other's checks (`Object.assign`), so the draft part's INV-016..022 went unchecked in the map; `allOf` now ANDs them, and the draft part promises no PRG-004. (2) A sealed part counted as `done` for its progress items; a sealed part is now neither pending nor done, and a part with a pending progress item is not sealed. Per the updated design-model skill, each part's mutants now run against that part alone, with `--cache .scratch/waiter-board/model/.check-cache`; `waiter-board-mutants.mjs` is back as it was and is not part of the final check. One finding from the per-part run: the running part had dropped `router.review.*.A` (its guard keeps it unreachable), so the fresh-eyes mutant survived; the action is back.
Final model check: PASS (60546 states, 22 INV, 4 PRG, mutants 32/32, ledger ids all modeled), exit 0, 2026-12-04 — per part with `--mutants <part>-mutants.mjs --cache .scratch/waiter-board/model/.check-cache`: `model.mjs` 5/5, `mailbox.mjs` 6/6, `judge.mjs` 9/9, `plans.mjs` 6/6, `plans-run.mjs` 6/6; then `waiter-board.mjs --ledger .scratch/waiter-board/ledger.md` once.
Ticket 08 cut (2026-12-04): plan `plans/08-a-card-holds-a-plan.md` (verification `plans/08-a-card-holds-a-plan.verification.md`, NEEDS GRILL → F-001..F-006 fixed in text, Q1–Q5 then decided by the user). Slice 4 → issues 22 (`plan-revisions`, walking skeleton), 23 (`plan-lifecycle`, blocked by 22), 24 (`plan-brain` + `sim/plans.sim.ts`, blocked by 23). Ticket outcome (user confirmed the decisions and the cut, 2026-12-04): TICKET_RESOLVED — A card holds a plan. Decisions D50–D67 accepted or recorded; INV-016..INV-022, PRG-004; Verification profile: model+dst. Plan `plans/08-a-card-holds-a-plan.md` consumed into issues 22–24.
- D68 accepted (user, 2026-12-06; slice 3 re-verify D-1, "keep D39"): D39's "disposed after 10 s" ends a judge session for the host slot. Pi SDK `dispose()` aborts and frees local resources without waiting for the upstream bridge request to stop; a brief upstream overlap after a hung model's grace is accepted. No code change.
- D69 accepted (user, 2026-12-06; slice 3 re-verify D-2, D-3, "accept D2-D3"): bounded crash windows. The router waits 28 microtask turns (`CRASH_SETTLE_TURNS`) between arming the deadline sleep and starting the runner; a deadline crash landing on the last turn counts as an in-flight judge. A prompt crash up to 50 ms (`ACCEPT_SETTLE_MS`) after a valid `decide` rejects the same `run()`; a later one rethrows on the runner's next call, before any prompt (a reply may already be committed, a legal after-commit crash point). A tie-free design is carried by `wayfinder/12-judge-crash-fences-hardening.md`.
- D70 accepted (user, 2026-12-06; slice 4 indicate D-3, "D3 yes fix this too"): amends D53 and D59. `approve`, `reject`, `hand_over` and a validation carry `rev`, the revision their actor saw; the store compares it with `current_rev` (`hand_over`: `approved_rev`) in the same transaction and a mismatch is `stale` with nothing written; `isLegal` decides the same. Harm prevented: an owner approves, or a verifier passes, a revision they never read. Delivered by `feedback-slice-4.md` FB-12.
- D71 accepted (user, 2026-12-06; slice 4 indicate D-1, "d1 a"): amends R8 of `plans/08-a-card-holds-a-plan.md`. `isLegal` stays the one predicate for whether the store accepts a command; `checkMoves` for the router additionally requires each router move to be on the to-do list (`nextActions`), as the model's INV-017 says ("the router acts only on listed actions"). So the router cannot submit an unverified draft, though the store would accept it; the owner's `force_submit` remains. Keeps repair `368599e`; probe `p2b` retired.

## Ticket 09: Plans move by themselves (started 2026-12-07)

Loaded by pick-flow -> trek. Source: `wayfinder/09-plans-move-by-themselves.md`; plan runner phase 3, sections 4.5, 4.6 and 4.8 (`my-home/docs/plan-runner/current-stack-plan.md`); D49 (phases 2–5 in order). Clean slate: slice 4 (`08-a-card-holds-a-plan.md`) accepted 2026-12-07 at `c30925e`; no open tasks. Verification profile: model+dst (map-wide; work-row lifecycle, dispatcher rounds, run holds, crash recovery, and worker-finished trigger re-entry are stateful and concurrent).

Open:
- K-worker-runner resolved → D72. Was: What runs a work row on this machine without Docker behind `startWorker(work)`.
- K-work-table resolved → D76. Was: Schema and lifecycle of `plan_work` + run tracking (run tokens, executor, `resume_from`, outcomes/concerns, `MAX_RUNS` cap, release on exit/crash).
- K-worker-finished-trigger resolved → D75. Was: `"worker finished"` Trigger shape, how it re-enters the router, and what lands in card chat.
- K-mechanical-router resolved → D75. Was: How and when the router drives mechanical `nextActions` without racing the judge.
- K-judge-plan-moves resolved → D74. Was: Judge moves that request work in this slice (vs ticket 10's full guides and planning loop) and transaction boundary between judge session and plan store.
- K-tk-cli resolved → D73. Was: `tkitchen` / `tk` CLI verbs (`plan`, `work`, `question`, `step`) with run tokens, JSON output, and transport.
- K-dispatcher-cadence resolved → D76. Was: Dispatcher round (`follow`, `release`, `finish`, `start`), wake/timer cadence, orphaned-run recovery on restart, and module boundaries.
- K-ticket09-proof resolved → D77. Was: Design-model extension (`plans-move.mjs` + `plans-move-mutants.mjs`) and DST fault matrix for work rows, dispatcher rounds, and router re-entry.
deliveries: 1
modules: 5 (plans, triggers, judge, new dispatcher/router, cli)
contract: y (kitchen.db work/run tables, new Trigger kind, CLI verbs + run tokens)

Ticket 09 decisions:
- D72 accepted (user, 2026-12-07; K-worker-runner -> Option A, brief AC5 confirmed): `WorkerRunner` port (`startWorker(work) -> handle`, `checkWorker(handle) -> running | exited`) ships with a `LocalTerminalPiRunner` adapter that spawns a visible `pwsh` terminal window running interactive `pi` (with `WORK_ID` + `RUN_TOKEN` in env, `--session-dir`, `--tools`, and initial prompt) and records the wrapper's OS PID on the run row. Calling `tk work finish` marks the run finished immediately (even if the interactive window stays open); if the PID exits before `tk work finish`, the next `follow` marks the run failed, releases holds, and emits a `"worker finished"` failure Trigger. Swappable to Herdr or Docker later by replacing only the `WorkerRunner` adapter.
  Accepted flow: `Dispatcher.start -> startWorker(work) -> pwsh window + interactive pi (PID saved) -> (tk work finish => finished | PID gone first => follow marks failed, releases hold, emits failure Trigger)`.
- D73 accepted (user, 2026-12-07; K-tk-cli -> Option A1): Worker CLI verbs (`tkitchen plan load|checkout|save`, `tkitchen question`, `tkitchen work start|finish [--concern]`, `tkitchen step ...`) talk over HTTP to a separate loopback-only internal listener (`127.0.0.1:0`, never exposed via Cloudflare Tunnel) inside `tkitchen board`. The dispatcher mints a 32-byte random `RUN_TOKEN`, stores only `sha256(RUN_TOKEN)` on `plan_run` scoped to `(work_id, plan_id, role, step_key)`, and passes `TK_URL` + `TK_RUN_TOKEN` in worker env. Every `/v1/tk/*` request hashes the Bearer token, checks active `plan_run` + scope (401/403 otherwise), writes via `SqlitePlanStore`, and wakes the router/dispatcher immediately; token is revoked on finish/crash. JSON output shapes are Agent decides (`brief.md`).
  Accepted flow: `Worker CLI -> POST 127.0.0.1:<ephemeral>/v1/tk/* (Bearer rawToken) -> sha256 lookup in plan_run -> scope check -> SqlitePlanStore write -> wake router/dispatcher`.
- D74 accepted (user, 2026-12-08; K-judge-plan-moves -> Option A): Keep `KitchenStore` and `SqlitePlanStore` on separate connections (preserving D50) and extend Slice 3's durable `judge_session.post_outcome` outbox to replay plan moves idempotently on commit and on restart (before starting new judges or mechanical transitions on that card). Plan moves are validated with `checkMoves` inside `decide`; `plan_work` insertion is idempotent on `requested_by = judgeSessionId` + `plan_work_one_open` unique index, guaranteeing at most 1 work row across crashes.
  Accepted flow: `Judge decide([plan, reply]) -> checkMoves -> KitchenStore tx (judge_session pending + ping_answer) -> replay plan moves into SqlitePlanStore (idempotent) + post Waiter reply (idempotent) -> mark post_outcome='done'`.
- D75 accepted (user, 2026-12-08; K-worker-finished-trigger + K-mechanical-router -> Option A): Add a `"dispatcher"` Trigger source (`run-finished:<runId>`, `threads: ["board:<cardId>"]`, `meta: { cardId, planId, workId, runId, role, stepKey, outcome, concern? }`) in `modules/triggers` (`tkitchen export` and `notices` already filter `source = 'git'`). `PlanRouter` runs an idempotent `advanceMechanical(planId)` pass first (on every `"dispatcher"` Trigger and after plan writes): while `nextActions(plan)` lists a `takenBy: "router"` action (`verify`, `submit`, `review`, `implement`, `close`), apply it directly or queue a `plan_work` row with zero judge calls. Then for a `"dispatcher"` Trigger: if outcome is `failed` or `concern`, or verify/review left findings (`not_ready`/`changes_requested`), or a planner left a new open question, hand the Trigger to `JudgeRouter` (batched under `judge_hold`); otherwise post one idempotent short Waiter status note to card chat and record a router Disposition.
  Accepted flow: `Dispatcher.finish -> Trigger(source='dispatcher', id='run-finished:<runId>') -> PlanRouter: advanceMechanical(plan) -> (failed|concern|findings|new open question => JudgeRouter | clean => 1-line Waiter chat note + Disposition)`.
- D76 accepted (user, 2026-12-08; K-work-table + K-dispatcher-cadence -> Option A1): Clean-slate startup on `tkitchen board` restart: any `plan_run` still `starting`/`running` from before a crash is marked `failed`, its token is revoked, its step hold is released, and a `"run-finished:<runId>"` failure Trigger is emitted so the judge decides next. Default `MAX_RUNS = 3` concurrent worker terminals across cards (configurable via `TKITCHEN_MAX_RUNS`). Internal worker routes carry `:planId` (`/v1/tk/plans/:planId/...`) and verify `route planId === token's plan_id` (`403` on mismatch). Dispatcher round (`follow → release → finish → start`) runs on a 1-minute timer and wakes immediately on new work or `tk work finish`; `resume_from` is rejected on `verifier` and `reviewer` (INV-020).
  Accepted flow: `Startup sweep (fail pre-crash runs + release holds + emit failure Triggers) -> Dispatcher round (1m timer + immediate wake): follow -> release -> finish -> start (CAS requested->starting up to MAX_RUNS=3) -> Worker calls /v1/tk/plans/:planId/... (token plan_id === route planId)`.
- D77 recorded (assumed, model+dst): Proof uses `model+dst` with `.scratch/waiter-board/model/plans-move.mjs` + `plans-move-mutants.mjs` (wired into `waiter-board.mjs`), plus a seeded DST suite `sim/plans-move.sim.ts` on real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + cleanup) with deterministic `VirtualClock`, `SeededIds`, `SeededRandom` (for `RUN_TOKEN`), and a fault-injectable `FakeWorkerRunner` (simulating clean finish, `--concern`, killed PID, concurrent rounds, and `ProcessCrash` across outbox commit, startup sweep, and trigger emission).

Ticket 09 invariants:
- INV-023 (D74, D76): Active runs never exceed `MAX_RUNS` and never go negative. — Harm: two terminals run the same work item or the host spawns past `MAX_RUNS`. — Model: `plans-move.mjs invariants["INV-023"]`
- INV-024 (D73, D76): A revoked `RUN_TOKEN` or cross-plan route call is never accepted by `/v1/tk/plans/:planId/...`. — Harm: a finished, crashed, or cross-plan worker mutates another plan or writes after its run ended. — Model: `plans-move.mjs invariants["INV-024"]`
- INV-025 (D74): A committed judge work move produces at most one open work row across crashes and outbox replays. — Harm: crashing between `judge_session` commit and `plan_work` replay duplicates or loses work. — Model: `plans-move.mjs invariants["INV-025"]`
- INV-026 (D72, D76): Every ended or failed run has its token revoked and its step hold released. — Harm: a dead worker leaves a zombie hold that blocks the plan forever. — Model: `plans-move.mjs invariants["INV-026"]`
- INV-027 (D75): Mechanical transitions never wake a judge session and `run-finished:<runId>` is emitted at most once. — Harm: mechanical steps waste judge calls or duplicate chat notes and triggers. — Model: `plans-move.mjs invariants["INV-027"]`
- PRG-005 (D72–D76): Every committed judge work request eventually reaches `pending_approval` or wakes the judge on concern/failure. — Harm: a work item gets stuck in `requested`/`starting`/`running` or its finished result is silently dropped. — Model: `plans-move.mjs progress["PRG-005"]`
Model check (ticket 09, covers D72–D77): `plans-move.mjs` PASS (87 states, 167 transitions, 5 INV, 1 PRG, violations=0, stuck=0, deadlocks=0, truncated=n, 3.8ms; mutants 7/7 killed).
Final model check: PASS (60633 states, 27 INV, 5 PRG, mutants 39/39, ledger ids all modeled), exit 0, 2026-12-08 — `plans-move.mjs` 7/7 killed, plus `waiter-board.mjs --ledger .scratch/waiter-board/ledger.md`.

### Edges (Ticket 09, confirmed 2026-12-08)
- **Callers and consumers:** `tkitchen board` (host), local worker terminals calling `tkitchen plan|work|question|step` over loopback HTTP, and future Tickets 10 (guides/planning loop), 11 (Board UI), and 06/07 (Work DAG). `tkitchen export` and `tkitchen notices` filter `source = 'git'` and are unaffected.
- **Workload:** Personal projects on one local host — a handful of active cards, 5–15 steps per plan, up to 3 concurrent worker terminals (`MAX_RUNS = 3`), ~3–6 localhost HTTP calls per run, 1-minute dispatcher fallback timer + immediate wake.
- **Setup and rollout:** Windows host with `pwsh.exe` and `pi.ps1` on PATH, no Docker, existing `~/.tkitchen/kitchen.db` (adds `plan_run` beside existing `plan_*` tables without data loss) and `~/.tkitchen/board.db`, optional `--public-url` Cloudflare Tunnel pointing only at board port (`127.0.0.1:3000`, never the internal `/v1/tk/*` port).

### Cutting gate & proof requirements (Slice 5 — Ticket 09, 2026-12-08)
- **Ticket outcome:** `TICKET_RESOLVED — Plans move by themselves` (confirmed by user 2026-12-08).
- **Decision completeness:** D72 (`contract settled`: `WorkerRunner` port + `LocalTerminalPiRunner`), D73 (`contract settled`: loopback `/v1/tk/plans/:planId/...` + `sha256(RUN_TOKEN)` + CLI verbs), D74 (`contract settled`: `judge_session` outbox replay into `plan_work`), D75 (`contract settled`: `"dispatcher"` Trigger + `PlanRouter` mechanical-first vs judge routing), D76 (`contract settled`: clean-slate startup + `MAX_RUNS = 3` + `plan_run` schema + `resume_from` guard), D77 (`contract settled`: `model+dst` seams + `plans-move.mjs` PASS + 7/7 mutants killed). Zero open contracts.
- **Independence:** `ALLOW`. Pending issues in `.scratch/waiter-board/issues/` are only `06-hitl-live-github-and-tunnel-smoke.md` (manual HITL, no code edits) and `21-hitl-real-waiter-on-this-machine.md` (manual HITL, no code edits). Slice 4 (`22–24`) is closed and accepted (`c30925e`). Zero shared files or contract overlap.
- **Proof requirements (Slice 5, `Readiness: planned check`):**
  - D72–D73: Expected: worker starts via `WorkerRunner`, calls `/v1/tk/plans/:planId/...` with `RUN_TOKEN`, finishes or is killed -> hold freed and token revoked. Proof: unit/integration tests + `waiter-board.md` Drive scenario 9 (P1–P5) + `sim/plans-move.sim.ts`. Success: `401` on revoked token, `403` on cross-plan token, hold released on kill/finish.
  - D74: Expected: `@waiter` on a card with a plan queues at most 1 work row even across host crash between `judge_session` commit and replay. Proof: `sim/plans-move.sim.ts` crash seeds (`INV-025`) + integration test. Success: 1 `plan_work` row and 1 chat reply.
  - D75: Expected: mechanical transitions (verify after save, submit after Ready, review after ready-for-review, implement after hand-over, close when settled) run with 0 judge calls; failures/concerns/findings/new open questions wake `JudgeRouter`; `tkitchen notices` and `tkitchen export` stay git-only. Proof: `PlanRouter` tests + `sim/plans-move.sim.ts` (`INV-027`, `PRG-005`) + CLI git-only check.
  - D76: Expected: two concurrent dispatcher rounds spawn 1 run; active runs never exceed `MAX_RUNS`; restart fails pre-crash runs and releases holds. Proof: `Dispatcher` tests + `sim/plans-move.sim.ts` (`INV-023`, `INV-026`, `PRG-005`).
  - Formal & DST (D77): `INV-023..INV-027`, `PRG-005`; model `.scratch/waiter-board/model/plans-move.mjs` + `plans-move-mutants.mjs` (7/7 killed) + `waiter-board.mjs` (27 INV, 5 PRG, PASS); seams: `VirtualClock`, `SeededIds`, `SeededRandom`, `FakeWorkerRunner`, real temp-dir SQLite (`kitchen.db` + `board.db`, strict close + cleanup); sweep `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` + `--trace` conformance against `plans-move.mjs`.
Size check: open=0 closed=8 waits=[] deliveries=1 modules=5 contract=y trend=-

### Slice 5 indicate decisions (2026-12-09)
- **D78 (user, 2026-12-09, slice 5 indicate D-1):** Slice 5 scenarios P1–P4 are accepted at Tier 2: integration tests on real SQLite and HTTP plus `model+dst`. On the real CLI only loopback isolation is proven. A full real-CLI drive (`@waiter` → plan → worker → judge) needs a scripted judge for `tkitchen board` (`modules/cli/lib/adapters/board-judge.ts:42`), a headless worker-launcher override on the CLI (`board-plans.ts:86-94`) and owner plan verbs (`run.ts:341-356`). These seams belong to [11 The board runs a plan](wayfinder/11-the-board-runs-a-plan.md); the real-model run is HITL issue 21. Amends the slice 5 proof requirement "waiter-board.md Drive scenario 9 (P1–P5)".


- **D79 (user, 2026-12-10, slice 5 re-verify FB-14):** The plans-move model follows D75 for replacement work: after a failed verifier run, `routerHandleTrigger` wakes the judge and requests one replacement while `runId < MAX_ATTEMPTS` (3, a model bound; the code caps retries with the step's release counter). New invariant INV-028 ("once the router has handled a failed verifier run, the verify step has work requested again") with a mutant that drops the replacement. Probe `s5-p8.ts` asserts `injected >= 1` instead of `=== 1` (user, 2026-12-10: the exact count contradicted the probe's own Trigger and note requirement).
