# NEEDS GRILL

Reviewed ticket 03, plan Steps 1–7, grounding delta GROUND-001–012, map and ledger at working tree `ab279b0`. `catalog-read skill:ground-code-decisions` exited 127 (`command not found`); `where.exe catalog-read` found no file. Applied the supplied skill summary and verifier checklist instead (F-001). `git ls-files '*CLAUDE.md'` returned nothing. Read `AGENTS.md`, `CODING_STANDARDS.md`, `CONTEXT.md`, `docs/MODULES.md`, ADRs 0001–0005 and the relevant plan-runner and Pi sources. No installation, model call, test suite or build run; this is a read-only verification of the plan, not an implementation test. External paths below: **Pi** = `C:/Users/Admin/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`; **my-pi** = `F:/MyWork/my-pi`; **bridge** = `my-pi/node_modules/pi-claude-bridge/src/index.ts`; **runner plan** = `F:/MyWork/my-home/docs/plan-runner/current-stack-plan.md`.

## Checklist

### Coverage
- ❌ Ticket-to-step: fresh judge/no memory and typed `decide` → 1/7 (D40–41); hold/batch/restart → 2/3 (D33–35); prompt → 3 (D42); final reply/live and label → 3/4 (D36–37); failure/caps → 5 (D37/39/44); Disposition → 6 (D38); real judge → 7. Whole chat, one answer under the ping, once-only outcome and Disposition fields aren't fully delivered as written (F-002–005, F-009).
- ✅ Out of scope: tickets concern replies, not executing work; D4/D31 (`ledger.md`, “Plan runner alignment”) and runner plan 4.4’s move list support deferring plan/work tools and digest/search. D32 escalation is explicitly a ticket choice, not an external notification. Existing issue 06 is a separate tunnel smoke (`ledger.md`, Slice 2 Cutting Gate).
- ✅ Named products: Pi SDK 1.7.0, Claude subscription via claude-bridge, and two independent hosts are gate facts; no aiLau/durable Pi/container required (ticket “Settled”; runner plan §§4.4/5.2). A-001 is confirmed; no finding about who pays. ❌ A-002/003/005 and D40/44 do not establish a supported rollout, account selection or data handling contract (F-014–016, F-018).
- ❌ Narrowing: D42 drops oldest chat; D38 omits token count/session path from Disposition; Step 7 counts no judge on the second host as an acceptance pass (F-002/003/016).

### Grounding
- ✅ Existing paths and symbols: GROUND-001 `Deliverer.runDue`/`boardChat`/`runBoard` (`deliverer.ts:97–130`, `run.ts:142–179,236–254`); GROUND-002/003 `isUserId`, `isChatEntryId`, `ChatEntry`, `entryFromRow`, `letterFromRow`, `postEntry`, `appendEntry` (`identities/lib/contract.ts:1–8`, `chat/lib/contract.ts:5–32`, `chat/lib/adapters/sqlite-store.ts:50–95,159–205`, `chat/lib/service.ts:72–119`); GROUND-004/005 `wireChatEntry`, `waiterWireStatus`, `waiter_status`, `retryWaiter`, `retryWaiterPing` and panel (`chat-routes.ts:61–73,173–184,224–240`, `waiter/lib/status.ts:1–12`, `live/web.ts:15–19,30–32,58–63`, `src/lib/board-api.ts:169–186`, `src/components/card-chat-panel.tsx:47–64`); GROUND-006/007 `Disposition`, `KitchenStore`, `parseDispositionMeta`, `formatHistory` (`triggers/lib/disposition.ts:1–12`, `store.ts:48–76,174–188,213–246,318–323`, `notices/lib/notices.ts:45–63`). New JudgeStore/Runner/Router, `postWaiterEntry`, `isChatAuthorId`, `waiterReplyId`, answer fields and reply/decide tooling are missing as expected, not shipped symbols. Pi SDK declarations, session-manager `create` (line 378), ToolDefinition `parameters` (478–490), `sessionFile`, `abort`, `dispose`, `getSessionStats` (`agent-session.d.ts:408,491,681,919`) and `getActiveToolNames` (`docs/sdk.md:30`) exist. Pi isn't a tkitchen dependency (`package.json:24–47`); registry availability not independently checked.
- ❌ Behavior: mailbox insert-before-delivered, one-level replies, WAL (both stores), and old guards are real. D40 tool/provider isolation and D44 login check are not established, board connection is zero-wait, and parsing of Disposition history is in `getHistory`/store before formatting (F-006/010/014/015/020). GROUND-002's quote is not the letter error string; `letterFromRow` throws `stored waiter letter row is malformed` (F-020).
- ❌ Both sides: known producer `waiterPing` puts the chat id/card/seq in `BoardTrigger.meta`; Deliverer writes it and `boardChat.onChange` broadcasts. Missing seams for startup, delivered eligibility, failure association and Retry, one-connection judgment/Disposition, shared serializer, client frame application, owner lookup and SDK readiness/cleanup. Proof precedents checked below; F-004/005/008–015/017/019/020/024–026.
- ❌ Precedents: D35's sync delivery loop does not settle a new async judge/outbox loop; D42 prompt order is precedent but truncation isn't; D43 real SQLite/DST is grounded, independent sequential model composition isn't proof of cross-stage interleavings (F-002/008/021). D34's WAL constraint is real, not proof of only one valid persistence protocol (F-007).
- ❌ Wiring: missing module root export, migration callers/fixtures, same-connection transaction ownership, Reply/Retry SSE and UI plumbing, shutdown and single-owner enforcement (F-005/006/010–013/019/020). Existing commands, config and test paths verified below.
- ❌ Conventions: ADRs 0001/0003/0004/0005 and `docs/MODULES.md:27–35,72–74` support the split and forbid private cross-module imports; omissions in F-011/019. `CONTEXT.md` “Chat entry”/“Archived card” conflict with nested-ping attachment and access policy (F-004/018). No copied cookout code proposed (ADR 0002); use existing shadcn components per `AGENTS.md` UI.

### Decisions and assumptions
- ❌ Rationale/decided/delegated: D32–40 mostly record all three, but D41–44 omit explicit delegation boundaries; key state/ownership contracts still require guessing (F-004–006/009–010/013/017–022).
- ❌ Bounded design challenge and `Settled by`: D34 code claim, D35 async integration precedent, D42 truncation precedent, D43 composition precedent fail grill-me (F-002/007/008/021). D32/33/36/37/38/39/40/41/44 already `choice`; no finding merely for proposing one option over another. D33/D38 omit extending the existing KitchenStore Disposition writer as a storage-ownership option (F-010).
- ❌ Precedent adds writer/behavior not present in original: extensions to the same chat/letter and disposition tables, async wake/error lifecycle, and coupled state in the model (F-008/010/013/021). No second writer for the same **notice** Disposition PK implied when consumer differs; the conflict is the shared transaction/connection and route/state ownership, not a duplicate notice.
- ❌ Dependencies: D32 needs the batch/owner contract; D34 posts and determines final state D37 reads; D35 reads D37 eligibility and enforces D39; D37 reconstructs D34, D38 outcomes read D32/D36 and the coverage rule; D41 validates D32; D42 also relies on D32/35; D43 must exercise D44 and D41; D44 needs D35 and D40’s check contract. Root labels don't account for these and the cycles obscure the cut (F-022).
- ❌ Machine-state shortcut: A-002/Step 7 treat an unknown laptop setup as equivalent to a supported second judge host (F-016). No option rejected solely as experimental, unofficial or risky by policy; pi-durable parked by the user. Actual data/retention permission still unconfirmed (F-018).
- ❌ Assumptions: A-001 confirmed; A-002 host capability/setup open; A-003 model registration is partly settled by code, runtime loader/compatibility remains a probe; A-004 performance not deducible and probe workload is wrong; A-005 purpose and local transcript/data-policy details require confirmation (F-014–018). Step 1’s TypeBox premise is answerable (F-019).

### Tests
- ❌ `## Tests` exists and covers pure prompt/moves, CAS/v1 preservation, author/idempotence, notices isolation, two-file crash points, failures and browser happy path. Missing: batch completeness/nested placement, retry restart, live state freshness, mixed-version and busy writes, concurrent boards, archived cards, real adapter cancellation/tool isolation and actual large-chat measurements (findings below).
- ❌ Seam siblings/commands: `npm test` → `vitest run` and `npm run verify` exist (`package.json:8–20`); `sim/waiter.sim.ts:12–55` pins crash/lock/retry coverage and cleanup; `vitest.sim.config.ts:4–12` matches `sim/**/*.sim.ts`, `sim/runner/waiter-runner.ts:758–760` reads `DST_SEEDS`. Siblings: `modules/chat/tests/{chat,order-slip,waiter-letter}.test.ts`, `modules/triggers/tests/{sqlite,board-trigger}.test.ts`, `modules/notices/tests/history-git-only.test.ts`, `modules/board-http/tests/{waiter-ping,web-e2e}.test.ts` (latter line 590). Formal executable exists and reads ledger and mutants (`F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js:122–126`); new suite/model files expected missing. Step 1 has no executable seam or defined workload; Step 2 misses combined mutant wiring (F-017/019/021).

### Risk and size
- ❌ Contracts/schema listed, but zero-wait judge writes, mixed-version readers, restarts with live judges and chat-data access/persistence aren't (F-006/014–018/020).
- ⚠️ `deliveries=1` and `contract=y` plausible; `modules=8` lacks an inventory after the omitted paths are included (F-023).
- ❌ Not independently startable: material choices remain about coverage, transaction/restart ownership, two-host SDK/auth and proof (F-002–026).

## Findings

### F-001 — Catalog standard unavailable ⚠️
- Plan says: “Evidence: [grounding.md] … ‘Ticket 03 delta’” (verification also requires skill catalog).
- Code says: `catalog-read skill:ground-code-decisions` → exit 127, `catalog-read: command not found`; `where.exe catalog-read` → no file.
- Why it matters: Used the supplied summary; any omitted skill rules were not checked.
- Kind: fact-fix

### F-002 — Whole chat silently becomes a lossy window ❌
- Plan says: “the oldest top-level threads are dropped” / “Settled by: precedent” (D42, Step 3).
- Code says: ticket “Context (K-context)” says “whole card chat, word for word”; runner plan §4.4:413–417 says “every message after [the digest], word for word” plus `chat_search`, not dropping earlier chat without a digest.
- Why it matters: Deferring digest does not approve omitting chat; precedent settles order only. A pending ping in a dropped thread must not lose its question text.
- Kind: decision
- Options: Recommend full chat within supported context and explicit too-large failure; or approve a bounded window keeping full pending pings; or include digest/search.

### F-003 — Disposition omits two named fields ❌
- Plan says: “Tokens and the session file stay on the `judgment` row” (D38, Step 6).
- Code says: ticket Question 6 names “the judgment row id, tokens, and the session file path”; `modules/triggers/lib/disposition.ts:1–12` only has `meta: { behindBy: number }`, no lookup contract.
- Why it matters: An eventual join doesn't establish that the Disposition records all three.
- Kind: decision
- Options: Recommend recording all three in judge meta; or approve judgment-ID indirection with a named reader and test.

### F-004 — Batch can mark pings replied without answering them ❌
- Plan says: “`to` must be one of this session's pings; … at least one move,” “answer under the newest ping,” and claim each batch ping (D32/33/36/38, Steps 2/3/6).
- Code says: `modules/waiter/lib/ping.ts:10–25` creates a separate Trigger per entry; ticket “Reply (K-reply)” says one final message; `modules/chat/lib/service.ts:85–92` flattens to `referenced.replyToId ?? referenced.id`; `CONTEXT.md` “Chat entry” forbids nested replies.
- Why it matters: Duplicate/omitted targets and mixed outcomes are valid under the proposed check but ambiguous per ping. Replying to a ping that is itself a reply does not visibly attach to that ping under the current rule.
- Kind: decision
- Options: Recommend exactly one outcome per ping plus visible ping attribution within the one-level thread; or approve one batch answer with explicit served-ping IDs and leave unnamed pings eligible. Test nested pings and duplicate/omitted/mixed targets.

### F-005 — No durable per-ping failure or reopen state ❌
- Plan says: “no `judgment_ping`” on failure; rebuild projection at start; Retry clears `answer`; judge scans unjudged (D33/35/37, Steps 2/3/5).
- Code says: `modules/waiter/lib/ping.ts:10–25` provides Trigger ID ↔ entry/card; `modules/chat/lib/adapters/sqlite-store.ts:222–240` marks/requeues by entry ID. D33's no-move failure row has card ID but no set of affected pings or retry generation.
- Why it matters: Cannot distinguish failed batches from newly received/retried pings after crash. A startup scan can also see an inserted Trigger before the letter is marked delivered.
- Kind: decision
- Options: Recommend per-Trigger failure/reopen state and a delivered-letter eligibility port; or make the board-side answer state authoritative for failure/Retry with a documented two-file recovery protocol. Test both write gaps and crash-before-delivery marking.

### F-006 — Busy handling and kitchen migration are not wired ❌
- Plan says: “already WAL + busy_timeout … judge writes are short,” v1→v2 in place (Risks, D33, Steps 2/3/6).
- Code says: `modules/cli/lib/adapters/run.ts:149` uses `{ busyTimeoutMs: 0 }`; `modules/triggers/lib/adapters/store.ts:58–76` only creates v1 from v0, and `:228–264` holds `BEGIN IMMEDIATE` for rounds. `modules/triggers/tests/sqlite.test.ts:12,42` and `board-trigger.test.ts:125` pin v1; latter lines 135–140 pin zero-wait.
- Why it matters: Busy writes can strand a claimed ping or lose the only wake. Fresh v2, concurrent upgrades and old readers seeing judge meta need explicit treatment; existing v1 assertions need updating.
- Kind: decision
- Options: Recommend short transactions plus scheduled busy recovery and a coordinated binary upgrade; or a bounded-wait judge writer plus an explicitly proven mixed-version rollout. Test real busy locks and concurrent migration.

### F-007 — WAL does not settle the outbox protocol ❌
- Plan says: “Settled by: code” for commit→post→mark and startup replay (D34).
- Code says: `modules/triggers/lib/adapters/store.ts:58–84` and `modules/chat/lib/adapters/sqlite-store.ts:100–123` enable WAL; `curl -fsSL https://sqlite.org/lang_attach.html` → “transactions continue to be atomic within each individual database file” under WAL; `.scratch/tkitchen-v1/plan.md`, Store, specifies an `effect` row keyed `(kind,key)` with retry/backoff as a design precedent, not shipped code.
- Why it matters: WAL constrains cross-file atomicity, not which persisted replay protocol to use. D34 has no recovery wake for a transient post/mark failure when no further judgment finishes; PRG-003 can fail without a crash.
- Kind: fact-fix
- Options: Relabel choice; recommend a judgment-row outbox with named scheduled retry and idempotent posting, or compare the dedicated persisted effect queue. Test transient writes, not only process crashes.

### F-008 — Deliverer precedent stops at the wake hook ❌
- Plan says: “Settled by: precedent” for scheduling/batching; “copy Deliverer” flags (D35, Step 3).
- Code says: `modules/waiter/lib/deliverer.ts:56–74,97–107` drains synchronously and calls `onChange` inside the delivery `try`; `modules/cli/lib/adapters/run.ts:170–177` currently only broadcasts there. `CODING_STANDARDS.md` §§1–2 require rethrowing `ProcessCrash` before normal failure handling and commit → announce → wake (wake in `finally`).
- Why it matters: A synchronous failure from newly hooked judge work can enter the delivery failure path after a successful write. Async scheduling differs; D35's cap timer also lacks a deferral case under D39's session-end/explicit-Retry rules.
- Kind: fact-fix
- Options: Relabel choice; recommend non-throwing enqueue/wake and explicit async slot ownership, or extend the orchestrator with a separate judge failure boundary. Prove judge failures cannot change mailbox delivery, injected crashes bypass ordinary failure handlers, and state what arms a timer.

### F-009 — Startup can delete a live board’s hold ❌
- Plan says: `releaseAllHolds()` on startup with “at most one judge session” per card (D33/35, INV-011, Steps 2/3).
- Code says: `modules/cli/lib/adapters/run.ts:204–254` opens the same home DBs independently of port without board `FileLock`; `runServe` and `runRoundCommand` use it (`:62–79,259–266`). `map.md` parks “two boards on one `board.db`.”
- Why it matters: Starting a second board can clear the first board's live hold and start another session. Stale release/commit must not apply to a successor hold.
- Kind: decision
- Options: Recommend exclusive board ownership scoped to the DB (not the existing serve lock) and token-checked release; or use owner-aware leases and fencing. Test two processes, not only reopen-after-crash.

### F-010 — Same database is not the same transaction ❌
- Plan says: new judge SQLite adapter and “one Disposition … in the same … transaction” (D33/38, Steps 2/6).
- Code says: `modules/triggers/lib/adapters/store.ts:56–60,213–246` owns a private `DatabaseSync` and calls `insertDisposition` from `applyRound`; ledger D30 documents why separate connections don't share a transaction. `modules/triggers/lib/disposition.ts:1–12` also requires `filtered`, `handbacks`, `at`, not specified by D38.
- Why it matters: Calling the existing writer from a separate connection isn't atomic with judgment. The existing owner's extension option and the transaction/proof seam are missing.
- Kind: fact-fix
- Options: Add to the existing choice: recommend extending the KitchenStore transaction boundary behind the judge port; or inject a same-connection writer into the new adapter without private/cyclic imports. Specify row mapping and rollback test.

### F-011 — Status reaches GET but not necessarily live UI ❌
- Plan says: “each change sends a `waiter_status` frame; catch-up carries it” (D37, Step 4).
- Code says: `modules/live/web.ts:15–19,30–32,58–63` rejects new states and has no reason; `src/app.tsx:63–68,83–101,166–179` stores/applies status only and independently merges GET snapshots; `src/lib/board-state.ts:112–121` lets incoming entries win. Reconnect already full-fetches (`app.tsx:220–227`).
- Why it matters: A frame/reason can be dropped or overwritten by a stale response. DB/frame agreement in sim cannot prove the browser's behavior.
- Kind: fact-fix
- Options: Name/update the live parser and app state in addition to `chat/web.ts`; trace reason and status end to end and add stale GET vs SSE and reconnect to `modules/board-http/tests/web-e2e.test.ts:590` sibling.

### F-012 — Retry wire contract hard-codes delivery ❌
- Plan says: judge Retry “clears `answer` and wakes the router” (D37, Step 5).
- Code says: `modules/chat/lib/service.ts:43–54` only requeues failed mail; `modules/board-http/lib/adapters/chat-routes.ts:224–240` broadcasts/returns `sending`; `src/lib/board-api.ts:169–186` rejects another success status. `modules/board-http/tests/waiter-ping.test.ts:503,543–552` pins body and archive auth.
- Why it matters: New branch doesn't have a response/frame contract or named router wake and browser mapping.
- Kind: decision
- Options: Recommend a typed result with `sending` for delivery and `received` for judge, under existing auth and publish-before-wake; or keep existing acknowledgement and derive real status only from frame/refetch. Pin both branches and double submit.

### F-013 — Server reply has no shared live publisher seam ❌
- Plan says: “the caller broadcasts `message_created`”; `postWaiterEntry` returns entry or existing (D34/36, Steps 3/4).
- Code says: `modules/board-http/lib/adapters/chat-routes.ts:61–73,178–184` has private `wireChatEntry`; `modules/chat/lib/contract.ts:24–32` requires `orderSlip: string` on append although SQLite allows null (`sqlite-store.ts:109–120,159–188`).
- Why it matters: Composition cannot reuse a private serializer, and the existing append port can't express no slip or distinguish insertion/replay for fan-out. Current card membership must be evaluated when publishing.
- Kind: fact-fix
- Options: Name a public canonical encoder and composition-owned publisher plus no-slip store operation/result. Prove reply → frame → parser → merge for current members, including replay.

### F-014 — Model resolution is not a subscription readiness check ❌
- Plan says: `runner.check()` “resolves the model, no prompt”; model is env value “or Pi's default”; A-003 unverified wholesale (D40/44, Steps 1/7).
- Code says: `my-pi/extensions/account.ts:592–607` registers clones at load and binds the registry on `session_start`; `my-pi/extensions/lib/claude-providers.ts:54–73,81–93` registers dummy `apiKey: "not-used"`, then checks profile readiness at stream time and permits API-key profiles. `Pi/dist/core/sdk.js:69–117` resolves settings/default model before constructing session, and `agent-session.js:2765–2787` emits start in `bindExtensions`; `Pi/dist/core/sdk.d.ts:21–22` expects a `Model`, not the env string.
- Why it matters: A registered clone may have no login, and the unrelated settings default may select the wrong provider/payment route. Step 1 must explicitly bind/resolve, and cannot treat an active model or generic SDK auth as subscription proof. The branch registration facts can move into grounding; the in-process probe remains necessary (my-pi's installed Pi is 1.5.2 per its `node_modules/@earendil-works/pi-coding-agent/package.json:3`).
- Kind: decision
- Options: Recommend a fail-closed provider/model/profile allowlist plus bridge profile readiness check with no prompt, and prove real subscription use in smoke; or approve a separate authenticated readiness probe. Do not silently select another configured model.

### F-015 — `decide` active is not end-to-end isolation ❌
- Plan says: `tools: ["decide"]` and bare loader mean `decide` “is its whole surface” and guide “is” the system prompt (D40/41, Steps 1/7).
- Code says: `Pi/dist/core/sdk.d.ts:26–45` says a non-MCP allowlist can leave MCP registered; `Pi/docs/sdk.md` “Codemode/MCP” says the bare SDK doesn't supply CLI built-ins. Bridge `:2033–2046,2063–2089` uses configurable strict MCP and Claude Code's default setting sources plus its preset system prompt, appending Pi content. `Pi/dist/core/resource-loader.d.ts:128–129` is the Pi system-prompt override, not a Claude Code preset override.
- Why it matters: Checking active Pi tools does not prove upstream tool/resource isolation or actual prompt ordering. The documented ticket mechanism is `noTools` + custom tools; the allowlist deviation needs an explicit equivalence test at the bridge seam.
- Kind: decision
- Options: Recommend explicitly suppressing SDK and Claude Code discovery, testing effective upstream tool names and prompt order, and failing closed on mismatched config; or approve a dedicated restricted bridge profile with its own isolated settings and proof. Keep typed `decide` as the only callable tool.

### F-016 — Second host can ‘pass’ without a working judge ❌
- Plan says: laptop “can be installed the same way” (A-002), Step 7 succeeds with “no waiter on this host,” and Step 1 allows A-003 false “with the fallback chosen.”
- Code says: ticket “Slice when resolved” requires a real answer; D8/D31 in `ledger.md` say independent boards with host-local judges. `my-pi/package.json:26,45–51` carries a checkout-relative bridge and version range; `my-pi/extensions/account.ts:1–52,592–607` relies on sibling imports and profile config. `Pi/dist/core/sdk.js:69–85` defaults config to the executing host.
- Why it matters: Neither a known working laptop install nor a specified bootstrap/fallback exists. Missing setup is not equivalent to delivering the requested second-host capability. A false probe leaves Step 7 up to the implementer.
- Kind: decision
- Options: Recommend supported setup and real-response acceptance on both, with the unavailable case a separate resilience smoke; or explicitly approve home-only acceptance and a follow-up for laptop judge. If Step 1 fails, stop and return to the gate rather than guessing a provider/runner.

### F-017 — Fixed probe can't validate latency or cancellation contract ❌
- Plan says: 43k chat under 180 s (A-004), “fixed prompt; … first-reply time” (Step 1), “under 60 s” (Step 7); D39/41 abort after timeout/decide.
- Code says: runner plan §5.1:596–601 measures first reply for different tstack workload, not final reply on a 43k chat. `Pi/docs/sdk.md` “Prompting”/“Subscribing” distinguish run completion and `agent_settled`; `Pi/dist/core/agent-session.js:2082–2099` makes `abort()` wait for idle. `modules/cli/lib/adapters/run.ts:246–254` closes stores after stopping the Deliverer, with no judge drain yet.
- Why it matters: A hung adapter could keep the card slot forever if abort is awaited, or keep running after the hold was released if not. An in-tool awaited abort could wait for itself. Shutdown can close DBs under a late callback. A small first-token sample proves none of these or the end-user target.
- Kind: decision
- Options: Recommend an absolute measured deadline through commit/post with abort, late-result fence and explicit shutdown/drain policy; or approve a cooperative timeout with a held slot until verified termination. Provide a runnable short/43k probe measuring first text, first valid decide and final reply; test late/double tool calls, nudge, SIGTERM and cancellation on the adapter seam.

### F-018 — Archived chat and durable prompt copies lack a data policy ❌
- Plan says: A-005 “it is what D31 accepted”; `postWaiterEntry` “skips access checks”; whole chat in persistent session (D36/40/42, Steps 3/7).
- Code says: `CONTEXT.md` “Archived card” says nobody can reach it; `modules/chat/lib/service.ts:57–67` rejects it; `modules/cards/lib/service.ts:161–175` archives/removes membership. `Pi/docs/sdk.md` “Session storage” says persisted session trees retain previous history. Ledger D31 describes prompt contents and no judge memory; gate facts approve subscription use, not archival/persistence changes.
- Why it matters: An archived card can still have queued/in-flight work; bypassing checks can disclose old chat to the provider or write onto an archived card. Persistent transcripts are a second copy even without conversational memory. Access, retention and archive races affect real friends' data.
- Kind: decision
- Options: Recommend explicitly confirming provider disclosure and local transcript retention/access, cancel or suppress new judging for archived cards and define how already committed moves recover; or explicitly approve completing pre-archive work with no external visibility and a documented retention policy. Test archive before judgment and before outbox replay.

### F-019 — Package and module wiring incomplete ❌
- Plan says: add to `package.json`, “plus `typebox` if the SDK needs it as a peer”; Step 2 creates module entries (Steps 1/2/7, D40, GROUND-009/012).
- Code says: `Pi/package.json:63` lists TypeBox `1.3.27` as a dependency, not a peer; `Pi/dist/core/extensions/types.d.ts:478–490` requires schema parameters. `docs/MODULES.md:27–35,72–74` requires the root export; `index.ts` shows the chat/waiter precedents. `package.json:8–24` has no existing judge probe command.
- Why it matters: To import TypeBox directly the probe must declare it directly; commit the lockfile when adding the exact dependency. Judge module root export, host config documentation, and probe invocation are not named, and the pure entry must not load Pi.
- Kind: fact-fix
- Options: Record SDK dependency evidence, spell out manifest + lockfile and direct TypeBox dependency if directly imported; name the adapter-only import, root exports, config docs and a reproducible probe command.

### F-020 — Notices filters after decoding unless the reader changes ❌
- Plan says: “`formatHistory` reads only git dispositions” keeps output byte-identical (D38/Step 6; GROUND-006).
- Code says: `modules/notices/lib/notices.ts:45–55` calls `store.listDispositions()` and groups by event, before rendering git-only triggers; `:56–63` only formats. `modules/triggers/lib/adapters/store.ts:174–188,318–323` decodes all rows using `behindBy` before grouping. Separately, GROUND-002 conflates row errors: `modules/chat/lib/adapters/sqlite-store.ts:55–56,81` throws `stored waiter letter row is malformed` for a letter with an invalid author.
- Why it matters: A formatting-only filter cannot protect the history reader from an unrecognized Disposition; narrowing must be at the actual read or after successful typed parse/join, including type consumers such as `modules/cli/tests/reflog-base.test.ts:132`.
- Kind: fact-fix
- Options: Correct both grounding claims and name `getHistory`/store decoder/filter and CLI consumers; extend `modules/notices/tests/history-git-only.test.ts` to insert a judge Disposition and keep git output identical.

### F-021 — Independent model composition cannot prove coupled interleavings ❌
- Plan says: compose `judge.mjs` into `waiter-board.mjs`, “Settled by: precedent” (D43, Steps 2/3/5, Tests).
- Code says: `.scratch/waiter-board/model/waiter-board.mjs:1–6,8–16,28–40` wraps disjoint state and disables second actions until first terminal; `waiter-board-mutants.mjs:2–8` explicitly imports old mutants; formal CLI lines 122–126 checks only the passed mutant set. `sim/runner/waiter-runner.ts:136–198` uses real DBs and faults; that precedent does fit.
- Why it matters: Sequential composition alone never sees a new delivery during an active judge or a shared crash/replay. New judge mutants won't run via the documented command unless the combined entry changes, and new ledger IDs must be wired to the checked model.
- Kind: fact-fix
- Options: Relabel composition proof choice; recommend shared coupled mailbox/judge actions and seeds aligned with those transitions, or an independent judge model with explicit nondeterministic arrivals and a separate conformance proof against real delivery. Name combined mutant/ledger wiring in Step 2.

### F-022 — Dependency graph changes the root choices ❌
- Plan says: D35 depends only on D33; D37 depends on D33/D35; D39 depends on D35/D37; D42 depends on D36; D44 depends on D37/D40 (Decisions).
- Code says: `modules/waiter/lib/ping.ts:10–25` ties eligibility/context to delivered card pings, and `modules/chat/lib/service.ts:43–54,85–92` has distinct Retry and thread paths. In the plan, D35 explicitly consumes status/retry from D37 and caps from D39; D42 consumes batched pings and D32 moves, D44 explicitly calls router start and Retry. D37 also presumes D34 posting/reconstruction; D38 presumes D32/D36 target/outcome; D41 validates D32; D43 requires D41/D44 cases.
- Why it matters: Adding direct dependencies from D42 and D44 makes D35 have five direct dependents (D37/D39/D42/D43/D44), above D37's four even adding D35; D35 moves into the root tier. D35↔D37 and D35↔D39 cycles hide the ownership/cut boundary. D32 also needs the batch and owner contract. D40's pin is settled independently, but its integration depends on a successful Step 1.
- Kind: decision
- Options: Recommend settling eligibility, projection, cap and cancellation contracts together before the router cut, then publishing an acyclic graph of the remaining choices; or make those independent policy contracts upstream of router implementation. Recompute roots after the split.

### F-023 — Size and tracer cut need a concrete inventory ⚠️
- Plan says: “deliveries=1 modules=8 contract=y”; Step 3 ends live/replied but the web wire change follows in Step 4.
- Code says: `docs/MODULES.md:7–24,72–74` counts vertical modules separately from web/sim; `modules/live/web.ts:58–63` is a required omitted module seam; `modules/board-http/lib/adapters/chat-routes.ts:61–73` still encodes only old status.
- Why it matters: The scalar isn't auditable and the first end-to-end issue depends on wire/state work assigned later. D27/28's real-SQLite tracer proof cannot be inferred from a raw DB success described as live.
- Kind: fact-fix
- Options: Enumerate affected modules and separate web/sim/root work. Spell out the tracer's canonical wire/status work and proof, leaving cosmetic badge/labels for Step 4 if appropriate.

### F-024 — Parallel bridge sessions share lifecycle state ❌
- Plan says: fresh Pi sessions, two simultaneously, single-host smoke per host (D39/40, Steps 5/7).
- Code says: bridge `:244,2473–2504,2569–2572,2634–2648` keeps process-shared sessions, clears whole maps/global stream on certain starts and on shutdown, and conditionally defers provider registration. `my-pi/extensions/lib/claude-providers.ts:10–29,66–71` prefers global bridge stream over module-global last-bound registry. `Pi/dist/core/agent-session-runtime.js:328–336` has explicit extension shutdown separate from `session.dispose()`.
- Why it matters: Finishing one fresh judged card may affect another active bridge session or its tool-result follow-up; omitting the lifecycle can leak mirror/query state. The scripted judge and one-card smoke can't prove either behavior. This is a code-grounded risk, not a claim that the live bridge already failed a run.
- Kind: decision
- Options: Recommend proving isolated lifecycle ownership with two overlapping real sessions (one cancels while the other needs a tool result/nudge) before advertising parallelism; or start with explicitly approved single-bridge concurrency until the bridge is isolated.

### F-025 — No real Host-owner login source for escalation ❌
- Plan says: `escalate` emits `@<host owner login>` and the prompt takes `owner` (D32/42, Steps 3/7).
- Code says: `modules/cli/lib/adapters/run.ts:123–131,142–160` logs but permits no owner, and `boardChat` doesn't get identity dependencies. `modules/identities/lib/contract.ts:24–36` defines stored login and `getUser`; `modules/identities/lib/service.ts:62–70,136–138` only holds owner ID privately and resolves the viewer, not the owner login for background work.
- Why it matters: Numeric configuration cannot supply a current GitHub login, including before the owner has signed in or after rename. A guessed tag changes the requested escalation behavior.
- Kind: decision
- Options: Recommend an explicit owner lookup port using the configured ID, only offering `escalate` when it resolves; or approve an untagged fallback naming the Host owner. Add missing-owner and owner-login-change proof.

### F-026 — Cap rejections can consume the session budget ❌
- Plan says: failures include “cap reached” and write a failed judgment; limit uses `sessionsSince` (D33/37/39/44, Step 5).
- Code says: proposed `judgment` fields in D33 distinguish `applied`/`failed` but have no typed session-start marker; GROUND-007 (`modules/triggers/lib/adapters/store.ts:46–55`) has no existing session count/state. Real start can fail before `sessionFile` exists (`Pi/dist/core/sdk.js:69–86`; `Pi/dist/core/agent-session.d.ts:491` permits undefined).
- Why it matters: Counting failed rows extends a cap lockout on repeated Retry; excluding all failed rows defeats the cap for timeouts/errors. Counting only completed rows loses starts interrupted by a crash.
- Kind: decision
- Options: Recommend a durable actual-session-start record independent of judgment result, excluding no-start rejections; or approve an attempt budget intentionally charging rejections. Test repeated cap Retry, timeout and restart inside the rolling window.

## Round 2 (re-verify)

- **F-007 ✅ resolved** — D34 is a choice, lists the separate effect queue, and adds scheduled retries for failed post/mark and busy-write seeds; WAL remains a constraint, not the design verdict (`modules/triggers/lib/adapters/store.ts:58–84`, `modules/chat/lib/adapters/sqlite-store.ts:100–123`).
- **F-008 ✅ resolved** — D35 is a choice; it keeps the after-delivery hook but moves the async drain out of `Deliverer.runDue`'s delivery `try`, names timer/wake ownership, and calls out `ProcessCrash` and commit → announce → wake (`modules/waiter/lib/deliverer.ts:56–74,97–130`, `CODING_STANDARDS.md` §§1–2).
- **F-010 ✅ resolved** — D33 drops the separate connection and extends `KitchenStore` as the existing transaction owner; D38 supplies `filtered`, `handbacks`, and `at` and Step 2 pins row round-trip (`modules/triggers/lib/adapters/store.ts:56–60,213–246`, `modules/triggers/lib/disposition.ts:1–12`).
- **F-011 ❌ still failing** — D37/Step 3 name SSE and state merge, but omit `modules/chat/web.ts:9–32,40–79`: `parseWaiter` rejects the new statuses and throws away reason/rev on all chat payloads, including catch-up and `message_created` (`src/app.tsx:182–190`). The proposed revision ordering also has a new restart/Retry gap (F-027).
- **F-013 ❌ still failing** — D36 fixes no-slip append/inserted result and names the canonical encoder and publisher, but the route can't receive the composition-root publisher on the named path: `BoardServerOptions` has no publish field (`modules/board-http/lib/contract.ts:6–14`), and `server.ts:62` passes only `auth, cards, chat, live, req, res, url` to `routeChat`. Add that handoff or name a public shared publisher both call directly, plus prove fan-out to current members on replay.
- **F-019 ✅ resolved** — Steps 1/2/6 name both exact pins, lockfile, runnable probe, root export and README config. Pi lists TypeBox as a dependency (`Pi/package.json:63`); `docs/MODULES.md:72–74` requires the root export. The probe must import the adapter through `modules/judge/adapters.ts`, not its private path (`.dependency-cruiser.cjs:13–18`).
- **F-020 ✅ resolved** — GROUND-002/006 now quote the actual letter error and read/parse order; D38 names a read-side SQL filter, per-consumer decode and the getHistory/CLI consumers, with a mixed-row regression test (`modules/chat/lib/adapters/sqlite-store.ts:55–56,81`, `modules/notices/lib/notices.ts:45–63`, `modules/triggers/lib/adapters/store.ts:174–188,318–323`). This resolves the new binary's reader, not compatibility with an older binary (F-028).
- **F-021 ✅ resolved** — D43 labels composition a choice and couples the judge to the mailbox's arrival/crash state; Step 2 names `mailbox.mjs`, combined model/mutant wiring and ledger check (old `.scratch/waiter-board/model/waiter-board.mjs:1–6,28–40` is sequential, and `waiter-board-mutants.mjs:2–8` is an explicit list).
- **F-022 ❌ still failing** — Parsed only `depends on:` across full decision blocks, counted distinct reachable downstream decisions (not the starting node; Step 1 is external; D42 counts as choice). Counts are **direct / total / choice-only total**: D32 **4/5/5**, D33 **7/11/10**, D34 **3/8/7**, D35 **6/7/6**, D36 **5/13/12**, D37 **3/7/6**, D38 **0/0/0**, D39 **2/7/6**, D40 **3/4/4**, D41 **1/1/1**, D42 **0/0/0**, D43 **0/0/0**, D44 **2/2/2**, D45 **4/5/5**, D46 **0/0/0**, D47 **0/0/0**, D48 **0/0/0** (code). As written the top three are **D36, D33, D34**, including or excluding code-labelled D48. Cycles D32↔D45 and D35↔D37/D39 inflate counts, and D35 names D34's timer without listing D34. Split upstream policy from router execution, make the graph acyclic, then recompute before marking roots.
- **F-023 ❌ still failing** — Step 3 now intends the browser tracer, but the actual label renderer is `src/components/card-chat-panel.tsx:47–64`, still reserved for Step 4; the current catch-up parser and publisher handoff are also missing from Step 3 (F-011/013). Move minimal label rendering to Step 3, keep cosmetics in Step 4, and count `lock` if extending `FileLock` for D47 (F-030); otherwise nine is only the declared list.

### F-027 — Revision and reply publication ordering is not guaranteed ❌
- Plan says: D37 the projection is “written … after each `kitchen.db` change,” startup rebuilds from `ping_answer`, and “the browser keeps the higher `rev`”; Retry deletes the authoritative row.
- Code says: `src/app.tsx:63–68,87–95,166–179` keeps pending live state and merges GET independently; `src/lib/board-state.ts:112–121` merges by entry ID. In the proposed schema, deleting `ping_answer` also deletes its only authoritative revision, while `judged` is committed before the reply is posted (D33/34).
- Why it matters: Rebuild or re-judging after Retry has no specified monotonic revision source across deletion/restart, so a browser can retain old `not_answered` or accept stale state. Publishing `replied` from `judged` alone can violate INV-014 in the crash-before-post window.
- Kind: fact-fix
- Options: Specify a durable monotonic revision or tombstone across Retry, and gate the `replied` projection on successful outbox posting. Add browser/DST coverage for Retry→restart and judged-but-unposted recovery.

### F-028 — Older binaries see judge rows, not just new tables ❌
- Plan says: “An older tkitchen binary reading a v2 `kitchen.db` sees extra tables only” (Risks).
- Code says: `modules/cli/lib/adapters/run.ts:335–338` invokes `getHistory`; `modules/notices/lib/notices.ts:45–55` calls unfiltered `listDispositions`; `modules/triggers/lib/adapters/store.ts:174–188,318–323` parses every row and throws `bad disposition meta` when `behindBy` is absent. D38 writes judge rows to that same existing table without `behindBy`.
- Why it matters: An older `notices` reader can fail after the first applied judgment even though v2 preserves all old tables and rows.
- Kind: fact-fix
- Options: Document the old history-reader incompatibility and coordinate rollout; add a fixture if mixed-version operation is claimed.

### F-029 — Archive visibility does not settle whether to discard a committed reply ❌
- Plan says: D48 is “Settled by: code”; silently mark an archived card's committed judgment posted without posting.
- Code says: `CONTEXT.md` “Archived card” says nobody can reach it; `modules/chat/lib/service.ts:57–67` rejects viewer access; `modules/cards/lib/service.ts:161–175` archives and removes members. None of these picks a terminal outbox state or stops an already running judge.
- Why it matters: The precedent settles visibility only. Marking posted without any post makes the outbox contract ambiguous; preserving with an explicit suppressed state is also viable. The stated skip policy needs an archive-during-session boundary, not just a pre-run and pre-post test.
- Kind: fact-fix
- Options: Relabel choice; recommend a distinct suppressed terminal result, no further model work after archive is detected, and a race test. Alternatively, preserve the committed item with an explicitly documented archive policy.

### F-030 — Existing FileLock cannot select `board.lock` ❌
- Plan says: D47 takes `FileLock` on `<kitchenHome>/board.lock`; inventory omits `lock`.
- Code says: `modules/lock/lib/adapters/lock-file.ts:155–169` exposes `constructor(home?: string)` and hard-codes `join(home ?? kitchenHome(), "kitchen.lock")`. `modules/cli/lib/adapters/run.ts:73,260` already uses the default for serve/round.
- Why it matters: Passing the proposed path as `home` gives `board.lock/kitchen.lock`; passing kitchen home acquires the serve lock. The named path is not available through that API today.
- Kind: fact-fix
- Options: Name the lock adapter change and keep `kitchen.lock` as the default, or use an explicitly chosen separate lock directory. Test two same-home boards and simultaneous board + serve.

### F-031 — Revised Pi options do not impose the claimed tool boundary by themselves ❌
- Plan says: D40 supplies `noTools: "all"` and `tools: ["decide"]`, then `bindExtensions()`.
- Code says: `Pi/dist/core/sdk.js:148–161` uses the explicit tools as `allowedToolNames`; `Pi/dist/core/agent-session.js:223–227` only filters registered MCP via that allowlist when it is empty or contains an `mcp__` entry. `agent-session.js:2765–2787` dereferences the `bindings` argument, so the written zero-argument call is not valid.
- Why it matters: Adding `noTools: "all"` alongside the nonempty allowlist does not make it an MCP denylist. The bare loader and the Step 1 upstream proof still matter.
- Kind: fact-fix
- Options: Use `bindExtensions({})` or explicit bindings, document option precedence, and give the loader/denylist genuine responsibility for excluding MCP. Retain the end-to-end tool probe.

### F-032 — Idempotent migration does not make a zero-wait opener safe ❌
- Plan says: D33 upgrades in `BEGIN IMMEDIATE`, “idempotent (two processes upgrading at once is safe).”
- Code says: `modules/cli/lib/adapters/run.ts:149` opens with `{ busyTimeoutMs: 0 }`; `modules/triggers/lib/adapters/store.ts:58–75` sets that timeout and executes `BEGIN IMMEDIATE` outside the transaction `try`. The retry loop at `:77–89` covers enabling WAL only, not opening a write transaction.
- Why it matters: A version recheck under the write lock protects the schema, but the zero-wait board opener can still exit on contention before that check; the new concurrent-upgrade test alone won't identify the required recovery policy unless it exercises the real zero-wait caller.
- Kind: fact-fix
- Options: Name bounded boot-time busy handling for the migration separately from steady-state mailbox writes; test a zero-wait board open racing a normal opener/lock holder.

### F-033 — Hold and running checks are not an absolute deadline fence ❌
- Plan says: D39's 180 s deadline through `applyJudgment` fences “any late `decide`” via D33's token and `running` check.
- Code says: `Pi/dist/core/agent-session.js:2082–2099` shows `abort()` waiting for idle; `modules/triggers/lib/adapters/store.ts:228–264` is the existing synchronous transactional precedent. D33's proposed guard checks ownership and running state only, not the deadline.
- Why it matters: A delayed timer or an awaited abort can leave the session `running` under the same token after expiry. A late callback can pass both proposed checks, violating INV-015.
- Kind: fact-fix
- Options: Include the deadline in judgment acceptance, invalidate the token/session before awaiting cleanup, and add a test with an expired clock and delayed timer/abort.

## Round 3 (re-verify)

Statuses below are for the plan and model, not for unimplemented production changes.

- **F-011 ✅ resolved** — D37/Step 3 now name `modules/chat/web.ts:28–32,40–79` (catch-up and shared chat-entry decoding, including live messages), `modules/live/web.ts:58–63` (status frames), and the revision merge in `src/app.tsx:63–68,166–190` / `src/lib/board-state.ts:112–121`. The tracer requires reconnect and stale-GET coverage.
- **F-013 ✅ resolved** — D36/Step 3 now specify the full producer-to-route handoff: exported encoder and inserted flag → composition publisher using current membership → `BoardServerOptions.publishChatEntry` → server → route, shared with the router. This names both ends of the gaps in `modules/board-http/lib/contract.ts:6–14`, `lib/adapters/server.ts:62,88–100`, and `lib/adapters/chat-routes.ts:61–73,178–189`.
- **F-022 ❌ root labels still need clarification; cycles fixed** — Parsed the 17 full decision blocks’ `depends on:` lines, with Step 1 external. Kahn's sort emits all nodes. The no-prerequisite decisions are **D33 and D36** (plus external Step 1); D39 depends on D33. By downstream impact (direct / distinct transitive), D36 **5/12**, D33 **7/11**, D34 **4/7**, D39 **2/7**, D35 **5/6**, D45 **4/5**, D32 **3/4**, D40 **3/4**, D37 **2/3**, D44 **2/2**, D41 **1/1**; all others **0/0**. If selecting three by impact, D34 ties D39 on transitive reach and wins on direct reach; D39 is not the sole third choice. D35 now lists D34 and D39.
- **F-023 ✅ resolved** — Step 3 now includes the actual label renderer (`src/components/card-chat-panel.tsx:47–64`), chat parser, publisher handoff and lock adapter; Step 4 is presentation/Retry UI. The ten-module inventory names live and lock, separate from web/sim. The cited E2E sibling really drives a browser (`modules/board-http/tests/web-e2e.test.ts:590–592`).
- **F-027 ✅ resolved** — D37 now keeps the only revision on the persistent board delivery row, bumps it on Retry/rebuild, and gates `replied` on `post_result = 'posted'`. Deletion of the kitchen answer no longer destroys the revision; the existing mailbox Retry updates the delivery row in place (`modules/chat/lib/adapters/sqlite-store.ts:234–240`).
- **F-028 ✅ resolved** — Risks explicitly require replacing old processes: the old reader calls unfiltered `listDispositions` (`modules/notices/lib/notices.ts:45–55`), which decodes all rows and rejects judge meta (`modules/triggers/lib/adapters/store.ts:174–188,318–323`). D38 adds the read-side filter for the new binary only.
- **F-029 ✅ archive policy corrected** — D48 is now a choice, calls for failure/abort of an in-flight judge and uses distinct `suppressed` for a committed, unposted judgment. Existing archive code settles access, not the judge policy (`modules/cards/lib/service.ts:161–175`; `modules/board-http/lib/adapters/card-routes.ts:326–335`). The explicit in-flight proof is still missing (F-036).
- **F-030 ✅ resolved** — D47/Step 3 explicitly extend `FileLock` with a name, preserving the default used by serve/round (`modules/lock/lib/adapters/lock-file.ts:155–169`; `modules/cli/lib/adapters/run.ts:73,260`).
- **F-031 ✅ resolved** — D40 uses `bindExtensions({})`, puts MCP exclusion on the restricted loader, and gates acceptance on the upstream tool probe. This matches Pi 1.7.0 `dist/core/sdk.js:148–161` and `dist/core/agent-session.js:223–227,2765–2787`; no runtime probe was run in this review.
- **F-032 ✅ resolved** — D33 separates the bounded-wait boot migration/judge connection from the zero-wait Deliverer, puts `BEGIN IMMEDIATE` inside retry, and Step 2 adds concurrent upgrade coverage. The existing board zero-wait open (`modules/cli/lib/adapters/run.ts:149`) and WAL-only retry (`modules/triggers/lib/adapters/store.ts:58–89`) are no longer presumed sufficient.
- **F-033 ✅ fixed in the plan** — D33/D39 fence writes against the absolute deadline even if the expiry callback runs late, and fail the session before nonblocking abort. This addresses Pi's idle wait (`dist/core/agent-session.js:2082–2099`). The model does not implement that deadline fence (F-034).

- **F-034 ❌ INV-015 does not check the contract.** `model/judge.mjs:80–107,257–268` can only deliver a late decide *after* the timer has already failed the row and dropped its hold; there is no clock or expired-but-still-running state, and `applyJudgment` tests only hold and row status despite the action label. The invariant at :198–203 checks only that `judgedBy` points to an applied session; a late commit that also sets the row to applied passes (confirmed in memory). `judge-mutants.mjs:60–82` leaves the row failed, so its kill does not demonstrate rejection of a real late commit. Add an independent expiry transition, race it against a delayed callback and changed hold, and assert no durable judgment/reply change on those decides.
- **F-035 ❌ INV-010–014 pass under narrower abstractions.** In `model/judge.mjs:173–196`, INV-010 counts judgments but does not assert that a previously judged row remains judged. INV-011 counts only live **and** running rows: `pingArrives0 → routerStartsSession → deadlineFires → pingArrives1 → routerStartsSession` leaves two `live` sessions on one card and still passes (:39–58,90–112); clarify whether the contract means logical ownership or no overlapping upstream execution. INV-012 uses counts per ping, not move IDs, and INV-014 checks only a reply count in that ping's bucket; both rely on exactly one correctly targeted move per ping by construction (:114–133,270–276). INV-013 counts generated waiter pings rather than persisted mailbox letters (:33,189–191), so it cannot express a waiter letter that never delivers. Keep the abstractions explicit or strengthen the state and assertions.
- **F-036 ❌ PRG-003 and D43 overstate model coverage.** `model/judge.mjs:114–169,206–219` has no archive, graceful shutdown, busy/backoff, or independently lost outbox wake. Posting/marking are always enabled when eligible on a running board; model progress therefore cannot catch a lost retry timer. Pings are assumed live, and the cap is a monotone count, not a rolling window (:7,39–73). The composed model seals independent parts (`model/waiter-board.mjs:1–6,37–45,58`), and with no fairness declaration the CLI checks reachability of completion, not eventual completion on every continuing schedule (`hackathon-grill-me/dist/formal/enumerator.js:190–193,401–431`). Label this as a bounded can-finish result or model these transitions explicitly; Step 5 should also pin archive *while judging*, not just before judging/posting.
- **F-037 ❌ D34 misattributes the 30-second retry to the Deliverer.** `modules/waiter/lib/deliverer.ts:17–27,105–131` has 1/2/4/8 s backoff and a fifth-attempt outcome check, not a 30 s repeating interval. Keep 30 s as an explicit judge-outbox choice, not existing Deliverer behavior.

Separate acceptance-source mismatch (not a code finding): plan Intent, D46, Step 7 and Rollout still say both machines; the latest user decision recorded in `ledger.md:264` makes this machine the slice-3 gate and the laptop ticket 05. Keep the README setup and local NotReady test; synchronize those plan sections with the accepted decision.

Checks run: parsed the plan's dependency blocks with Node and topologically sorted them; ran the documented formal CLI with `--ledger` and `--mutants` (PASS: 2,923 states, 7,992 transitions, 15 INV, 3 PRG, 18/18 mutants); exercised the INV-011 and INV-015 gaps in memory. No installs, model-provider calls, application tests, or source edits.
