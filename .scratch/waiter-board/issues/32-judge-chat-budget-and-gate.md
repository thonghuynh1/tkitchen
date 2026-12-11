---
repo: C:/Hackathon/tkitchen
step: judge-summary-and-gate
slice: 6
parent_tickets: [10-agents-plan-a-card]
covers_decisions: [D85, D87, D99]
status: closed
blocked_by: [29-waiter-opens-a-plan-and-role-guides]
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 6
- Plan: `.scratch/waiter-board/plans/10-agents-plan-a-card.md` → Step `judge-summary-and-gate`
- Originating ticket: `.scratch/waiter-board/wayfinder/10-agents-plan-a-card.md#slice-6--agents-plan-a-card`

## What to build

Each judge session reads at most 60k tokens of chat: the prompt carries the summary and the newest 20k; more comes through `chat_read` and `chat_search`, metered and limited to the grant's card by `JudgeGate`; the judge saves a summary in its durable decision.

Covers `10-agents-plan-a-card/R9, R10, R19, R20`, `INV-033`, `INV-034`.

## Implementation map

### Accepted decisions (carry verbatim)

- **D99**: prompt = guide + plan + last summary + newest entries up to 20,000 tokens + ping lines + a line naming any skipped seq range ("messages A–B not shown; use chat_search"). Summary capped at 8,000 tokens, each ping line at 4,000 with a "truncated, use chat_search" marker keeping its seq and author; summary + ping lines ≤ 20,000 — pings that do not fit stay pending under the judge hold for the next session; the push fills what is left (possibly nothing). `chat_read(beforeSeq)` pages ≤ 8,000; `chat_search(query)`. The meter counts summary, ping lines, pushed entries and every tool result (chars ÷ 4) against 60,000; when spent the gate answers "chat budget used up; decide with what you have". An entry over 8,000 tokens is cut with the truncation marker. The "chat too long for the waiter" refusal is removed. The guide tells the judge to search before answering about older decisions.
- **D85**: when entries were skipped or the chat after the last summary passes 60,000 tokens, `decide` must carry `summary` (else refused, judge retried once); stored with `upto_seq` = the newest entry in the prompt, in the same commit.
- **D87**: exactly three tools — `decide`, `chat_read`, `chat_search` — no shell, file or network tool. `JudgeGrant { cardId; planId: PlanId | null; sessionKey; expiresAt; budgetTokens; usedTokens }` minted where a session starts; tools act only on the grant's card and plan; checks: grant not expired, session live, card reachable (`ChatService.checkAccess` rules: exists, not archived); rechecked at `decide` commit. No tool takes a card or plan parameter. Every returned entry is wrapped as untrusted data, as in the prompt.

### Contracts

- `JudgeGate.readChat(grant, beforeSeq)` / `searchChat(grant, query)` → `JudgeChatEntry[] | { refused: string }`.
- `JudgeOutcome.summary: string | null` (built in `modules/judge/lib/adapters/judge-turn.ts` → `outcomeFor`).
- `ChatStore.readEntriesBefore(cardId, beforeSeq, limit)`, `ChatStore.searchEntries(cardId, query, limit)`.
- `kitchen.db` `user_version` 3: `judge_session` gains `summary TEXT`, `summary_upto_seq INTEGER`, `plan_id TEXT`; `judge_summary (card_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, text TEXT NOT NULL, session_key TEXT NOT NULL, at TEXT NOT NULL)`. `JudgeSessionRow` (`modules/triggers/lib/judge-rows.ts`) gains `summary`, `summaryUptoSeq`, `planId` (move the plan id from task 29's moves JSON into the column, reading either).

### Today (grounded)

- `modules/triggers/lib/adapters/store.ts` (767/800 lines) upgrade handles v0/v1 only, writes `user_version = 2`.
- `prompt.ts:109–111` refuses past `contextWindow − 20,000`; `modules/judge/tests/prompt.test.ts:42` tests a 40k window refusal.
- `pi-judge.ts:312` forwards only `params.moves`; `customTools: [decideTool]`, `tools: ["decide"]` (`:326,331`).
- `router.ts` (785/800) builds the prompt and commits; `replayUnposted` (`:396–415`) rebuilds lines from current chat; `reply-poster.ts` → `commitAndPost` marks posted (`:95–110`).

### Required edits

- `store-upgrade.ts` (new) with v0, v1, v2 branches → `user_version = 3`; `store.ts` calls it.
- `judge-summary-store.ts` (new) reads/writes `judge_summary`.
- Extract prompt building, commit and `replayUnposted` from `router.ts` into `judge-commit.ts` (new); commit stores `summary`, `summary_upto_seq` (prompt snapshot) and `plan_id`; live and restart replay write `judge_summary` from the row in `commitAndPost` before `record("posted")`.
- `chat-window.ts` (new) builds the chat part; `buildJudgePrompt` uses it.
- `judge-gate.ts` (new); `pi-judge.ts` registers `chat_read`, `chat_search`, forwards `params.summary`; grant minted in `board-judge.ts` wiring; update `scripts/judge-probe.ts` and `modules/judge/tests/router-world.ts` doubles.
- `ChatStore` methods in `modules/chat/lib/contract.ts` and `adapters/sqlite-store.ts`.

## Acceptance criteria

- [ ] Chat window
  - Test: `modules/judge/tests/chat-window.test.ts` (new) → "300 entries → summary + newest ≤ 20k + 'messages 1–240 not shown'", "one 30k entry → truncated marker", "short chat → everything, no skipped line", "a 12k summary and five 6k pings → summary cut to 8k, three pings cut to 4k fit, two stay pending for the next session, push 0, reads left 40k"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Chat window" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Gate and budget (INV-033, INV-034)
  - Test: `modules/judge/tests/judge-gate.test.ts` (new) → "read and search return only the grant's card", "pages ≤ 8k", "the meter counts summary, ping lines, pushed entries and tool output", "after 60k total the gate refuses with 'chat budget used up'", "read and search results are wrapped as untrusted data", "expired grant refused", "archived card refused", "decide after expiry refused at commit", "tool schemas have no card field"; `pi-judge.test.ts` → "after binding the configured provider extensions the model-visible tool list is exactly decide, chat_read, chat_search"
  - Fails when: mutant "gate does not count tool reads against the chat budget" (`agents-guard-mutants.mjs`) is reproduced
  - Expected: every case named above passes against real SQLite rows and the real wiring
- [ ] Summary is durable
  - Test: `modules/judge/tests/router.test.ts` → "skipped entries and decide without summary → refused, judge retried once", "upto_seq is the newest entry in the prompt even if a message arrives during the session"; `plan-moves-outbox.test.ts` → "crash after commit: restart replay writes judge_summary from the stored summary and upto_seq, once", "old outbox row without summary replays as before"; `prompt.test.ts` → replace the 40k refusal case with "a 40k window no longer refuses; the push stays 20k"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Summary is durable" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Upgrade
  - Test: `modules/triggers/tests/judge-upgrade.test.ts` → "v2 → v3 adds the judge_session columns and judge_summary; reopen is a no-op"
  - Expected: every case named above passes against real SQLite rows and the real wiring
  - Fails when: "Upgrade" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] DST seeds
  - Run: `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/judge.sim.ts`
  - Expected: 0 violations with the new commit shape
  - Fails when: "DST seeds" is removed or stubbed (the cases assert stored rows and real calls, not mocks)
- [ ] Gate
  - Run: `pnpm exec vitest run modules/judge modules/chat modules/triggers && pnpm run check`
  - Expected: all pass; `RESULT: PASS`; `router.ts` and `store.ts` ≤ 800 lines
  - Fails when: "Gate" is removed or stubbed (the cases assert stored rows and real calls, not mocks)

## QA review

- **Pass on re-review** at `51cb13e7c87787f9d1177a09fb5a365ff034a714`. See the [independent QA evidence](../../../.verification-evidence/issue-32-qa.md).
- **Chat window: Pass.** The exact 1–240 skipped range, truncation, short chat, and ping split pass against SQLite.
- **Gate and budget: Pass.** The locked-write probe still refuses the stale grant after plan replacement. The meter and allowlist pass, and the unmetered-read mutant is killed.
- **Summary durability: Pass.** The 40k Pi retry, snapshot sequence, restart replay, and old-row compatibility pass.
- **Upgrade: Pass.** The real v2 database upgrades to v3 and reopens with its summary intact.
- **DST seeds and gate: Pass.** 300 seeds with zero violations, 127 focused tests passed, and the pinned gate reports `RESULT: PASS`. `router.ts` has 796 lines and `store.ts` has 766.
- **Restart trace conformance: Pass.** `boardStarts` now reports `none` instead of `thinking`; all nine restart steps and the other three scripted traces conform to the unchanged model.

Previous review:

- **Fail on re-review** at `bdfea4c45c79ecfa09df956ff4c5cf0408eccfb0`. Issue 32 remains open. See the [independent QA evidence](../../../.verification-evidence/issue-32-qa.md).
- **Gate and budget: Pass.** The grant is rechecked after a real SQLite lock and plan replacement. The stale judgment does not apply or post a reply, and no work is queued for the replacement plan. The named unmetered-read mutant is killed.
- **Chat window, summary durability, and upgrade: Pass.** The focused SQLite and Pi adapter cases pass.
- **DST seeds and gate: Pass.** 300 seeds ran with zero violations, all 127 focused tests passed on rerun, and the pinned gate replay reports `RESULT: PASS`. `router.ts` has 794 lines and `store.ts` has 766.
- **Separate trace conformance: Fail.** The restart trace still reports `thinking` at `boardStarts` where the model requires `none`. The other three judge traces conform.

Previous review:

- **Fail on re-review** at `95d7cb51f04e5af4c3a55fac1ee77098e5039f55`. Issue 32 remains open. See the [independent QA evidence](../../../.verification-evidence/issue-32-qa.md).
- **Chat window: Pass.** The four required SQLite cases pass, including the exact 1–240 skipped range. An omitted newest row now triggers a skipped-range line and a summary without advancing the snapshot past the newest shown row.
- **Gate and budget: Fail.** The meter, three-tool allowlist, and named formal mutant checks pass. The gate refuses a replaced plan before the first commit attempt. If that attempt hits SQLite contention and the plan changes during backoff, the retry still applies the judgment and posts the stale reply. It does not queue work for the replacement plan.
- **Summary durability: Pass.** The 40k Pi adapter case opens a second session after a summary refusal and saves that session's summary. Snapshot and restart replay tests pass, including old rows without summaries.
- **Upgrade: Pass.** A real v2 database gains the v3 columns and summary table; reopening preserves the summary.
- **DST seeds: Pass.** 300 seeds, zero violations.
- **Gate: Pass.** All 126 focused tests passed. The commit-pinned gate replay reports `RESULT: PASS`. `router.ts` has 797 lines and `store.ts` has 766.
- **Separate trace conformance: Fail.** The judge model rejected the restart trace at `boardStarts`. The trace still showed `thinking` where the model expected `none`.

Previous review:

- **Fail** at `15d909172da35566fd61c6ca4968a79b467a7519`. See the [independent QA evidence](../../../.verification-evidence/issue-32-qa.md).
- **Chat window: Fail.** The 300-row fixture reports 1–241, not 1–240. A newest entry that does not fit can be omitted without a skipped-range line.
- **Gate and budget: Fail.** The token meter and named mutant check passed, but a stale grant can post against a replacement plan and queue work there.
- **Summary durability: Fail.** The stored snapshot and replay cases passed. The Pi adapter refuses a missing summary, but the router does not start the required retry.
- **Upgrade: Pass.** A real v2 database upgrades to v3 and reopens with the saved summary intact.
- **DST seeds: Pass.** 300 seeds, zero violations.
- **Gate: Pass.** All 123 focused tests passed; `pnpm run check` reported `RESULT: PASS`. `router.ts` has 796 lines and `store.ts` has 766.

## Blocked by

- Local: `29-waiter-opens-a-plan-and-role-guides.md` (produces the `{ planId, moves }` commit and `PostedSession.planId` that this task moves into `judge_session.plan_id`; AC "old outbox row without summary replays as before" covers both shapes)
