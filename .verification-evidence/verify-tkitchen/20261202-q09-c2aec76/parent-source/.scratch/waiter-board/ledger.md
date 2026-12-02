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
