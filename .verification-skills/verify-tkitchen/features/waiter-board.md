# Waiter board (board and card chat)

Spec: `.scratch/waiter-board/map.md`, `.scratch/waiter-board/wayfinder/01-board-and-card-chat.md`, `.scratch/waiter-board/wayfinder/02-waiter-reaches-the-owner.md`, `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md`, `.scratch/waiter-board/ledger.md` (D1–D5, D7–D48).

## Sub-features

- Local-hosted board (`tkitchen board [--port <n>] [--host <addr>] [--public-url <url>]`) backed by `~/.tkitchen/board.db` (leaving `kitchen.db` untouched)
- GitHub OAuth sign-in (`UserId = github:<numeric id>`) with single host owner (`ownerGithubId`) and invite-only access for non-owners
- Kanban cards across `Todo`, `Doing`, and `Done` columns, owner soft-delete (`archived_at`), and per-card multi-use invite links with "Close sharing" and individual member removal
- One-level card threads, `@waiter` mention detection with `@` composer picker, and live board + chat updates over a single per-user SSE stream (`GET /v1/stream`) with `?after=<seq>` catch-up on reconnect
- Waiter ping: a Chat entry that says `@waiter` becomes one Waiter ping (`source: board`, Thread `board:<card>`) in the host's `kitchen.db` through the Waiter mailbox in `board.db`; the message shows `sending to waiter…` → `received`, or `not delivered` with Retry; an Order slip makes a repeated POST save one Chat entry; `tkitchen notices` and `tkitchen export` stay git-only
- Waiter replies (judge): when a Waiter ping lands in `kitchen.db`, `JudgeRouter` on `tkitchen board` takes a per-card hold and the host slot, runs one fresh Pi SDK judge session over the card's whole chat with `decide` (`reply` or `escalate`) as its only tool, commits the judgment + `judge` Disposition in `kitchen.db`, posts one Waiter reply (`author_id = 'waiter'`) under each ping through an idempotent outbox, and projects `thinking… → replied` (or `not answered · <reason> · Retry`) live with a never-reset `waiter_rev`
- Plans move by themselves: `@waiter` on a card with a plan queues at most one `plan_work` row via the judge's durable outbox; `Dispatcher` runs rounds (`follow → release → finish → start`, up to `MAX_RUNS = 3`) behind a swappable `RunLauncher` port (`LocalTerminalPiLauncher` spawning a visible `pwsh` + interactive `pi` terminal); workers call `tkitchen plan|work|question|step` over a loopback-only internal HTTP API (`/v1/tk/plans/:planId/...`) authenticated by `sha256(RUN_TOKEN)`; finished runs emit one `"dispatcher"` Trigger (`run-finished:<runId>`) that `PlanRouter` handles mechanically first (verify, submit, review, implement, close with zero judge calls) and escalates to `JudgeRouter` on failure, concern, findings, or new open questions

## How to get to it (user POV)

The host owner runs `tkitchen board` (with `--public-url https://board.<domain>` behind a Cloudflare Named Tunnel on a personal machine, or localhost-only on a work laptop). Friends sign in with GitHub via an invite link, see only the cards they belong to, chat live, and lose access immediately when removed or when the owner closes sharing.

## The GitHub stand-in

Automated drives run the real CLI with `node --import scripts/fake-github-fetch.mjs`. It answers only GitHub's token and user URLs at the `fetch` boundary: the OAuth `code` is the person's key in `FAKE_GITHUB_USERS` (`{"owner":[42,"owner"],"alice":[2,"alice"]}`), and every call is logged to `FAKE_GITHUB_LOG`. Everything else (HTTP, SSE, SQLite, the built page) is the real product.

## Drive scenarios

### 1–3 and restart: the CLI journey (`executable`)

```bash
node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs [runDir]
```

Starts `tkitchen board --port 0 --public-url https://board.example.test/` in an isolated `TKITCHEN_HOME`, then drives four people (owner 42, alice 2, charlie 3, stranger bob 99) over HTTP and SSE and reads `board.db` read-only. Prints `PASS`/`FAIL` per check and a `SUMMARY`; exit 1 on any FAIL. Evidence: `transcript.log` (every request, response, cookie and SSE frame), `checks.log`, `board.log`, `fake-github.log`.

- **S1 sign-in and host owner**: page and script asset served; `/v1/me` 401 unauthenticated; authorize redirect, code exchange and cookies derive from `--public-url` (`Secure`, `HttpOnly`, `SameSite=Lax`); CSRF state mismatch 400 with no session row; `returnTo=//evil.test` → `/`; owner `isOwner: true`, bob `false`, bob 403 on create with no row, bob sees `[]`; logout → 401.
- **S2 cards and invites**: multi-use link (same token until revoked, idempotent re-redeem); member move; stranger 403; member cannot invite/remove/close/delete; owner cannot be removed (400); removal revokes the link (410 on replay) and keeps Charlie; fresh token differs; Close sharing removes all non-owners and revokes; soft-delete keeps the row with `archived_at`, removes every non-owner member row, revokes every invite, and 404/410 on all routes.
- **S3 live chat**: `card_created`/`card_moved`/`message_created` live to members only; 1-level threads (reply-to-reply flattens); unknown `parentId` 400 with nothing written; `@waiter` rule (`@Waiter,` and `@waiter:` true; email, inline code, `@waiters`, fenced code false); `?after=<seq>` returns exactly the missed messages; removal, Close sharing and archive each send `card_removed` and end the stream before the HTTP response; post-removal messages never reach the removed person (SSE or catch-up); owner's stream survives archive.
- **Restart**: messages, flags, sessions, revoked invites and delivered pings survive a board restart; label revisions must not go backwards.

### 4. Deterministic simulation and model conformance (`executable`)

- `DST_SEEDS=2000 pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts` holds `INV-001`..`INV-004` and `PRG-001`.
- `DST_SEED=<n> DST_TRACE_OUT=<file> pnpm exec vitest run --config vitest.sim.config.ts sim/board.sim.ts`, then `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/model.mjs --trace <file>` exits 0.
- Limit: the DST drives in-memory doubles and calls hub revocation itself, so it does not exercise SQLite or HTTP route wiring. Product guard breaks are checked by `.scratch/waiter-board/evidence/slice-1-probes/gate-catches-guard-breaks.sh`.

### 5. Board web UI, two browsers (`executable`, Playwright MCP)

Start the board for a browser: `TKITCHEN_HOME=<world>/home TKITCHEN_GITHUB_CLIENT_ID=verify-client TKITCHEN_GITHUB_CLIENT_SECRET=verify-secret TKITCHEN_BOARD_OWNER_GITHUB_ID=42 FAKE_GITHUB_USERS='{"owner":[42,"owner"],"alice":[2,"alice"]}' node --import file:///<repo>/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs modules/cli/lib/adapters/main.ts board --port 47831`.

Use persona `browser_*` for the owner and `persona2_browser_*` for Alice. Sign-in: click the `Sign in with GitHub` link (an invite link redirects by itself), read `state` from the GitHub URL the browser lands on (decode it twice), then navigate to `/v1/auth/github/callback?code=<owner|alice>&state=<state>`. Targets: `role=button[name='New card']`, `#new-card-title`, `role=button[name='Copy invite link']`, `[data-testid^="invite-url-"]`, `textarea[aria-label='Chat composer']` (type `@` with `slowly: true`, then Tab or Enter picks `@waiter`; a non-slow `type` replaces the draft), `button[aria-label='Open chat for <title>']`, `[data-testid='member-github:2'] button`, `role=button[name='Close sharing']`, `role=button[name='Delete card']` then `Confirm delete`.

Check, without reloading: Alice's board after joining (no owner controls, chat open); the picker; live messages both ways and the indented reply; a live column move; removal, Close sharing and delete each drop the card from Alice's board with "This card was removed from your board and its chat has closed."; the old link shows "This invite link is no longer valid"; a fresh link lets her rejoin.

Also checked by `pnpm exec vitest run modules/board-http/tests/web-e2e.test.ts` (headless Chromium, injected OAuth port).

### 7. Waiter ping reaches the kitchen (shipped, slice 2; synced at `bb13570`)

Run: `node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs` (Node, not bash). Give it a private `TMP`/`TEMP` when any other waiter sim runs on the machine: W7 checks that the shared sim temp root `%TEMP%\tkitchen-waiter-sim` is empty, and a concurrent sweep fills it.

- **W1 one ping**: owner posts `@waiter can you look at this?` with an Order slip; `kitchen.db` gets exactly one `event` row with `source='board'`, `threads=["board:<card>"]`, `actor=github:42`, `human=1`, `addressed='direct'`, id `sha256("board-waiter\0<card>\0<entry>")`; both members see `received` live; catch-up shows delivered status or the later judge outcome. Works with `tkitchen serve` not running.
- **W2 repeated POST**: the same Order slip posted again returns `200` with the first entry; still one Chat entry and one Waiter ping; a missing or malformed `orderSlip` is `400` with nothing written.
- **W3 kitchen locked**: hold a write lock on `kitchen.db` for under 15 s → the ping lands when it frees; hold it for longer → `not delivered`; Retry (any member) → `sending` → `received`, still one Waiter ping. Retry on a plain message → `409`; a delivered but unanswered ping now uses the judgment Retry branch (J4).
- **W4 crash**: kill the board right after posting; restart → the pending letter is delivered; one Waiter ping.
- **W5 git-only readers**: with board rows in `kitchen.db`, `tkitchen notices` history and `tkitchen export` print exactly what they print without them.
- **W6 upgrade**: start the board on a slice-1 `board.db`; old chat stays, new pings work.
- **W7 DST**: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` holds INV-005..INV-009 and PRG-002 on real SQLite; the sim temp root is empty afterwards; `DST_SEED=<n> DST_TRACE_OUT=<file>` then `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/mailbox.mjs --trace <file>` exits 0.
- **W5 limit**: the journey's notices history is empty, so its before/after match does not include git Triggers. `node .scratch/waiter-board/evidence/slice-2-probes/p7-git-only-cli.mjs` runs `round` first and compares notices and export byte for byte with one git Trigger present.
- **Slice-2 review probes**: `bash .scratch/waiter-board/evidence/slice-2-probes/run.sh [p1..p5]` (see `feedback-slice-2.md`).

### 8. Waiter reads and replies (`executable`)

Run the full Node journey from the repo root, or pass `--judge-only` to rerun J1–J5 in a fresh directory. `pnpm build:web` and a Chromium executable (set `CHROME_PATH` if not auto-detected) are prerequisites. Run only one browser-test invocation at a time: the browser suite rebuilds `dist/web`. No `.env` is loaded; inherited judge variables and `NODE_OPTIONS` are removed from child processes. Never run the real judge probe for the offline journey.

```bash
VT=.verification-skills/verify-tkitchen/scripts/vt.mjs
R=.verification-evidence/verify-tkitchen/$(date +%Y%m%d-%H%M%S)-waiter-board
node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs "$R" # optional --judge-only
node "$VT" cleanup "$R"
```

The judge phase creates `$R/judge-world` with `vt new`, uses detached Base `ab279b0` temporarily for genuine v1 databases, then drives this checkout's CLI on that same world. For replay and reader isolation only, it seeds one committed, unposted judgment using the store adapter (never runs a model); observations use the real CLI, HTTP/SSE and read-only SQL. The journey stops its board children, removes its worktree and calls `vt cleanup` on the nested world. Evidence: `$R/checks.log`, `$R/transcript.log`, `$R/judge-world/`, `$R/j*.log`, and the raw `$R/j5-*` reader outputs.

The production CLI has no scripted-judge switch. It selects a NotReady runner with no model, and Pi with a model. Success/fault coverage below uses existing injected-runner tests; it does not claim a successful real Claude turn.

- **J1 probe & Pi SDK**: `scripts/judge-probe.ts` resolves `claude-bridge-2/claude-opus-5-5` under Pi 1.7.0 with `decide` as the only tool on both sides, `check()` distinguishes ready vs not ready without sending a prompt, and SDK imports stay confined to `modules/judge/lib/adapters/`. **Offline:** exact pins and `git grep`; fake-session readiness tests prove zero prompts. `scripts/judge-probe.ts` has no check-only flag and proceeds to `run()` when ready, so the real model and bridge tool list are not verified here.
- **J2 live answer, badge & batching**: posting `@waiter <question>` moves the label `sending… → received → thinking… → replied` live and after catch-up; one Waiter reply (with `waiter` badge, never treated as a card member, never creating a mailbox letter) appears under the ping; a second ping sent while a session runs waits for the hold and is judged in the next session; `escalate` tags the Host owner (or says `Host owner:`). **CLI:** no-model path to `not_answered`; **integration:** live answer, reconnect, badge, batching and escalation.
- **J3 upgrades, outbox replay & board lock**: `kitchen.db` upgrades v1 → v2 in place (including concurrent openers); `board.db` gains `answer`/`answer_reason`/`waiter_rev` in place; board restart replays an unposted judgment once (`waiterReplyId`) without re-judging; `replied` appears only after the reply is posted; a second `tkitchen board` on the same home exits 1 (`board.lock`) while `tkitchen serve` still runs beside it. **CLI:** both upgrades, seeded outbox replay and lock coexistence; **integration:** concurrent v1 openers.
- **J4 failures, caps, deadline, Retry, rev & archive**: NotReady host (`no waiter on this host`), model error (`waiter error`), `no-decide` (`waiter gave no answer`), timeout (`waiter timed out`, host slot held until idle, late `decide` refused), per-card hourly cap (`waiter limit reached, try later`), and chat too long (`chat too long for the waiter`) each show `not answered · <reason> · Retry`; Retry returns `202 { ok: true, status: "received" }` for `not_answered` (vs `sending` for delivery failure, `409` otherwise) and re-checks readiness; a stale GET cannot undo a newer `waiter_rev` frame; archiving a card skips pending pings, aborts running sessions, and suppresses unposted replies. **CLI:** no-model reason and `202` Retry/recheck; **integration:** scripted faults, cap/deadline/fence, stale GET, archive and Retry UI. A scripted-router check also asserts the too-long label without calling the runner.
- **J5 git-only readers**: with `judge` Dispositions in `kitchen.db`, `tkitchen notices --history --json` and `tkitchen export --json` stay byte-identical. **CLI:** both outputs must contain real git history even before adding the judge Disposition.
- **J6 DST & model conformance (`separate drive`)**: not run or counted by the journey. `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts` holds `INV-010..INV-015` and `PRG-003` on real SQLite with empty temp root; `DST_SEED=7 DST_TRACE_OUT=.scratch/waiter-board/model/dst-trace-judge.jsonl` conforms to `.scratch/waiter-board/model/judge.mjs`.
- **J7 hands-on smoke on this machine (`HITL`)**: following the README host setup, a real `@waiter` question gets a real answer under the ping on this host, and removing the login/model shows `not answered · no waiter on this host` with Retry.

### 6. Live GitHub OAuth + Cloudflare Named Tunnel smoke (`HITL`, issue 06)

- On the home PC behind `https://board.<domain>`, two real GitHub users sign in, join via invite link, chat live, and verify instant removal / Close sharing.

### 9. Plans move by themselves (`executable`, partial CLI + integration)

```bash
pnpm build:web
node .verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs [runDir]
```

Run from the repo root. The journey uses `netstat.exe` on Windows or `lsof` elsewhere to inspect only the spawned board's listening endpoints. It starts the real `tkitchen board` with fake GitHub OAuth at the fetch boundary and an isolated `TKITCHEN_HOME`; it does not load a model or launch a terminal. It stops its board by PID in `finally`. Logs (`checks.log`, `transcript.log`, `board.log`, `p*-integration.log`) go under `.verification-evidence/verify-tkitchen/<stamp>-plans-move/` by default. `BLOCKED` means the CLI path is not verified; the journey exits 1 for failed assertions or tests, not for the documented CLI blocks.

- **P1 queue, token and listener** — **CLI:** two listeners bound to `127.0.0.1`, public board path returns `404`, internal path without bearer returns `401`, and real `tkitchen plan load` with a bogus token exits 1 with JSON `unauthorized`. Sign in, create a card, post `@waiter`, observe `no waiter on this host`, and confirm zero plan, work and run rows (read-only SQL). **Blocked:** the board exposes no plan-open action; the worker API assumes an existing plan and active token; the production board has no offline scripted judge. Without the first queued work there is no live token to drive authenticated `work`, `plan`, `question`, or `step` commands. **Integration:** `tk-cli.test.ts` drives real CLI subprocesses against a fixture loopback listener; `tk-server.test.ts` covers `work start/finish`, load/checkout/save, question/step operations, revoked `401` and cross-plan `403`.
- **P2 mechanical transitions** — **CLI blocked:** no planner save or verifier run; no public owner command for approval/hand-over before implementation either. **Integration:** `plan-router.test.ts` and `board-plans-wiring.test.ts` cover planner-save → verify, ready → submit, implement/review/close and a deterministic planner Waiter note, without calling a judge on the mechanical path. This focused run does not replay every clean run to check note idempotency. Approval/hand-over are performed through the fixture store.
- **P3 judge wake** — **CLI blocked:** no active worker to kill or finish with `--concern`, no planner run to leave an open question, and no offline scripted judge to observe. **Integration:** `dispatcher.test.ts` covers failed-worker hold/token cleanup and one announcement, and concern metadata; `plan-router.test.ts`, `plan-router-questions.test.ts`, and `plan-moves-outbox.test.ts` cover escalation, verifier findings, planner question timing, and JudgeRouter handling of dispatcher Triggers. The focused run does not separately assert a reviewer `changes_requested` wake.
- **P4 recovery, cap, outbox and readers** — **CLI blocked:** no pre-crash runs, committed plan moves or dispatcher Triggers to restart, race, replay or compare readers against. **Integration:** `dispatcher.test.ts` covers startup cleanup, overlapping rounds and the cap; `plan-moves-outbox.test.ts` covers crash-boundary replay; `dispatcher-trigger.test.ts` checks git-only lists and export rows with a dispatcher Trigger present, not a byte-for-byte comparison of the two reader CLI outputs.

To unblock a full drive, expose board owner plan-open and approval/hand-over operations and a supported offline scripted judge. The board also picks `LocalTerminalPiLauncher` directly; its command/launcher overrides are constructor-only. On Windows a fake `pi` alone still starts a visible `pwsh`; use a supported headless terminal override if one is added. The journey does not seed databases, intercept the launcher or use live credentials to work around these limits.

- **P5 DST & model conformance**: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` holds `INV-023..INV-027` and `PRG-005` on real temp-dir SQLite with empty temp root; `DST_TRACE_OUT` conforms to `.scratch/waiter-board/model/plans-move.mjs`.

### 10. Agents plan a card (`planned`; real run is `HITL`)

- **A1 the waiter opens a plan** — the Host owner's `@waiter plan <change>` opens a Plan and starts a planner; a member's change request gets a waiter question to the owner first; a plain question gets only a reply.
- **A2 question and answer** — the planner asks a Plan question with options; the owner's chat answer is recorded and the planner saves the next revision, continuing its stored session (same program, under 200k tokens) or starting fresh.
- **A3 fresh verifier and hard block** — a verifier in another session, with no brief, records findings; a blocker stops submit and force submit, warnings do not; three blocked checks in a row raise "blocker needs you".
- **A4 long chat** — past about 60k tokens the Judge saves a Chat summary with its decision and finds older messages through `chat_search`, limited to its own card.
- **A5 work pause** — a setup failure pauses all workers after one run; three failed runs pause the card; a run is noted at 30 min and killed at 2 h; `@waiter retry` from the owner lifts the pause.
- **A6 real run (HITL)** — on one real card with `TKITCHEN_JUDGE_MODEL` and `TKITCHEN_WORKER_MODEL` set: `@waiter` → question → chat answer → revision 2 → fresh verifier (different session id, no brief in its prompt) → Submit; record tokens and time per judge event and for Revise continued vs fresh.
- **A7 DST & model conformance** — the agents sim holds `INV-029..INV-033`, `PRG-006`, `PRG-007` on real temp-dir SQLite; its trace conforms to `.scratch/waiter-board/model/agents-plan.mjs` and `agents-guard.mjs`.

### 11. The board runs a plan (`planned`)

- **B1 3-role permissions & Members dropdown** — invitees join as `editor` by default; owner adjusts any member between `editor` and `viewer` via `PATCH /v1/cards/:id/members/:userId/role` (`card_members_updated` SSE); `viewer` chats normally but `@waiter` saves with `mentionsWaiter: false` (zero mailbox letter/Trigger) and Plan writes return `403`; `agent`/`router` attempting `approve`/`reject`/`hand_over`/`request_verify` fails at core with `422 human_required`; every `plan_decision` persists an immutable `{ id, name, kind }` actor snapshot.
- **B2 Split Card Modal & single-truth Plan/Projections** — clicking a card opens the Big Split Modal (`Chat` left | `Workspace plugin` slot right with Plan/Projections plugin) with zero below-board layout shift; `GET /v1/cards/:id/plan` returns revision, `previousRevision` diff, questions, findings, pauses, and `nextActions`; answering a question in the Plan pane or in Chat updates `kitchen.db` and refreshes both panes live.
- **B3 Explicit Verify Plan gate & blocker auto-fix** — while open questions remain, `request_verify` returns `409` and `[Verify Plan]` stays disabled, and `MechanicalAdvancer` does not spawn a verifier mid-grill; once 0 open questions remain, clicking `[Verify Plan]` sets `verify_requested_rev`, spawns a fresh verifier, submits clean revisions to `pending_approval`, and carries `verify_requested_rev` forward through blocker-fix revisions until clean or a human question/escalation.
- **B4 Approve, mandatory Reject comment, Hand over, Unpause & stale-rev guard** — `reject` with blank comment returns `400` with no state change; `reject` with comment returns `pending_approval -> draft` and triggers planner revision; `approve` / `hand_over` on matching rev succeeds (blocked when an open blocker exists); in-flight `approve` on stale `rev` returns `409 stale` and refreshes the modal; `unpause` lifts card/host work pause.
- **B5 Needs-you filter toggle & monotonic live SSE** — board header shows `All (N) | Needs you (M)` filter toggle + per-card derived action badges (zero mutable `workflow_state` column; `Todo / Doing / Done` stay 3 human-moved columns); `plan_updated` SSE carries monotonic `planSeq` so out-of-order HTTP responses never roll back the modal; card archive or role demotion immediately closes or downgrades the open modal.
- **B6 Real-board CLI seams (D78) & DST/model conformance** — `tkitchen board` supports scripted judge + headless launcher test seams and owner/editor plan routes so `.verification-skills/verify-tkitchen/scripts/journeys/plans-move.mjs` clears all 4 previously `BLOCKED` CLI checks; `sim/board-plan-ui.sim.ts` holds `INV-035..INV-038` and `PRG-008` on real temp-dir SQLite with trace conformance to `.scratch/waiter-board/model/board-plan-ui.mjs`; `pnpm run verify:ui` passes with 0 violations across all viewports.

## Gotchas

- `board.db` lives beside `kitchen.db` under `TKITCHEN_HOME`; ordinary card/chat operations have no kitchen event; `@waiter` writes to the isolated `kitchen.db`.
- The board refuses to start without `dist/web`: run `pnpm build:web` first.
- `.gitattributes` (`* text=auto eol=lf`) keeps the working tree LF even with `core.autocrlf=true`, so run `pnpm check` in your checkout; no separate LF worktree is needed. If `format:check` flags line endings in a file checked out before `.gitattributes` landed, run `pnpm exec oxfmt <file>` on it.
- Each waiter sim process makes its own temp root (`%TEMP%\tkitchen-waiter-sim-XXXXXX`) and removes it once empty, so W7 and a parallel DST sweep no longer collide.
- The slice-2 probe runner prints `FAIL` only when a probe reached an assertion and it failed; any other non-zero exit (import error, crash, timeout) prints `ERROR` and proves nothing.
- `board.sh` needs `curl`; on a machine where group policy blocks `curl.exe`, the journey's S1 page/asset check covers the same ground.
