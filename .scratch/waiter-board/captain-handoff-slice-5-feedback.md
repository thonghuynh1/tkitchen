# Captain handoff: waiter board slice 5 feedback fixes (FB-1 to FB-12)

Written 2026-12-09 by the fb5 engineer when the user left the office. D-1 was decided by the user as option (a): P1–P4 stay at the Tier 2 integration proof, and the missing seams (scripted judge for `tkitchen board`, headless launcher override, owner plan verbs) are ticketed under ticket 11 / issue 21. **No seam was built.** The indicate session records D-1 and the ledger.

## Workspace

- Work was done in a separate git worktree, because the shared checkout `C:/Hackathon/tkitchen` carries other sessions' uncommitted edits, among them foreign edits to `modules/cli/lib/adapters/board-plans.ts` and `run.ts` (a `sessionRoot` change) that are not part of this work.
  - Worktree `C:/Hackathon/worktrees/tkitchen-fb5`, branch `tstack-fb5-slice5`, cut from `25e3c58`. Its commits were then fast-forwarded onto `feature/waiter-board` (see "Landing").
  - Probe runner (outside the repo): `C:/Hackathon/fb5-scratch/probe.sh <p1..p9> [site]` runs one probe with a private `TMP`/`TEMP` and prints `exit=<code>`.
- Gate on the committed state (worktree, `769a5df`): `pnpm run check` → `RESULT: PASS`.
- Indicate record files stay uncommitted and untouched: `feedback-slice-5.md` (only `Status`, `Triage`, `Fix` were filled), `verification-slice-5.md`, `side-report-slice-5.json`, `evidence/slice-5-*`, the `.verification-skills` changes, `wayfinder/09`.

## Uncommitted edits in the shared checkout (not part of this work)

`modules/cli/lib/adapters/board-plans.ts` and `modules/cli/lib/adapters/run.ts` in `C:/Hackathon/tkitchen` carry uncommitted indicate FB-13 edits (a required `sessionRoot`). They were left untouched: not committed, stashed, reverted or reformatted. The only time they moved was inside one `git stash push` / `git stash pop` pair of those two files around the fast-forward, which restored them byte for byte (same diff apart from line offsets). The indicate session reviews and commits them.

They are not part of the `pnpm run check` proof. That check (`RESULT: PASS`) ran at `769a5df` in the clean worktree `C:/Hackathon/worktrees/tkitchen-fb5`, **without** them in the tree. `pnpm run check --job=types` in the shared checkout, **with** them applied on top of the landed commits, also passed. The full check with them applied was not run.

## Item status

| FB | State | Commit | Probe | Notes |
|---|---|---|---|---|
| FB-1 | fixed | `5ba4158` | `s5-p1` exit 0 | verdict needs a whole-number `rev` (HTTP 400, stale 409); CLI refuses `ready`/`not_ready` without `--rev`; reviewer verdicts unchanged |
| FB-2 | fixed | `28a9c7a` | `s5-p2` exit 0 | `start` takes an unheld `changes_requested` step (status unchanged); holder then `rework`s; held step refused to others |
| FB-3 | fixed | `b3ed1fb` | `s5-p3` exit 0 | router work id and requester carry the attempt number; the router skips its enqueue while work for the step is open |
| FB-4 | fixed | `c16c281` | `s5-p4` exit 0 | `plan_work.matched_requests` (JSON, new column, no new table) remembers a coalesced judge request |
| FB-5 | fixed | `edebbfe` | `s5-p5` exit 0 | judge skips a card with an unposted session; `PlanRouter` takes `isHeld`; `onReplayed` → `PlanRouter.onCardReleased` re-runs the held pass |
| FB-6 | fixed | `46302fb` | `s5-p6` exit 0 | `withVisibleNote` prepends one deterministic reply to a handback decision that has no chat move |
| FB-7 | code committed, **probe cannot pass** | `fda47a7` | `s5-p8` mechanical exit 1 | see "Decision needed" |
| FB-8 | code committed, **probe cannot pass** | `5cf07dc` | `s5-p8` marker exit 1 | same |
| FB-9 | code committed, **probe cannot pass** | `edebbfe` | `s5-p8` publication exit 1 | same; `ReplyPoster` posts, then wakes in a `finally` |
| FB-10 | fixed | `fda47a7` | `s5-p7` exit 0 | `ProcessCrash` rethrown in board-plans wake, tk server and tk client |
| FB-11 | fixed | `769a5df` | `s5-p9` exit 0 | `closeE2eStores` attempts all five closes and raises an `AggregateError`; the runner records a seed violation |
| FB-12 | **not started** | none | combined mutant command exit 1 | see "Next steps" |

Order followed: FB-7+FB-10 (one commit, same files), FB-8, FB-1, FB-2, FB-3, FB-4, FB-5+FB-9 (one commit, same router path), FB-6, FB-11.

## Decision needed (FB-7, FB-8, FB-9): the `s5-p8` probe contradicts itself

`s5-p8.ts` runs the marker and mechanical loops before it applies `S5_P8_SITE`, so no site can exit 0 unless both loops pass. The mechanical loop asserts `injected === 1` ("ordinary fault hit"), where `injected` counts every call of the faulted `loadState`. After a correct fix (the dispatcher is woken despite the failed pass) the router calls `loadState` twice more while routing the run-finished Trigger, so `injected` is 3. The same probe also requires, in the same instant, one Trigger and one Waiter note (`immediate: {triggers: 1, notes: 1}`), and the note cannot exist without those two calls. No implementation can satisfy both. At `25e3c58` the assertion held only because nothing woke the dispatcher.

Evidence that the rules hold: a copy with that one assertion relaxed (`assert(injected >= 1, ...)`) exits 0 for all three sites with `uncaught: []` and publish-before-wake order. Recreate it from the repo root:

```bash
sed "s#assert.equal(injected, 1, 'setup: ordinary fault hit');#assert(injected >= 1, 'setup: ordinary fault hit');#" \
  .scratch/waiter-board/evidence/slice-5-probes/s5-p8.ts > .scratch/waiter-board/evidence/slice-5-probes/dbg-p8.ts
S5_P8_SITE=mechanical node .scratch/waiter-board/evidence/slice-5-probes/dbg-p8.ts   # repeat with marker and publication
```

The rule edits the probe, which this session may not do. Indicate should fix the assertion (`injected >= 1`), then mark FB-7/8/9 on re-verify.

## Next steps

1. FB-12 (mutants add-only exception granted by the user). Add mutants to `.scratch/waiter-board/model/waiter-board-mutants.mjs` that target INV-023..INV-027 and PRG-005; do not touch properties, bounds, coverage rules, `waiter-board.mjs` or `plans-move.mjs`. Proof: `node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/waiter-board.mjs --mutants .scratch/waiter-board/model/waiter-board-mutants.mjs` → exit 0; `plans-move.mjs --mutants plans-move-mutants.mjs` → 7/7; `waiter-board.mjs` → PASS (60,633 states); trace conformance for seeds 1, 7, 11, 42, 1234.
2. Final gates, one at a time: `pnpm run check` (`RESULT: PASS` at `769a5df`), `DST_SEEDS=300 pnpm exec vitest run --config vitest.sim.config.ts sim/plans-move.sim.ts` (0 violations, no `tkitchen-*-sim-*` left; only `DST_SEEDS=100` ran per item), `DST_SEEDS=300` for `sim/judge.sim.ts` and `sim/plans.sim.ts`.
3. After the p8 decision: the three sites exit 0; set FB-7/8/9 `Status: fixed`.

## Risks

- FB-3 (D75) queues a replacement as soon as the earlier work ended, also after a failed run, while the judge is woken for the failure; a step whose worker keeps failing is capped only by the step's release counter, not by the router.
- FB-4 adds a column (`matched_requests`) by `ALTER TABLE` at open; old files upgrade in place.
- FB-5's gate reads `judge_session` rows (`status = 'applied'`, `post_result IS NULL`). A session whose reply can never post would hold its card; the retry runs on a 1 s → 30 s backoff.
- `modules/judge/lib/router.ts` is at 783 lines (limit 800). Posting moved to `reply-poster.ts` and startup recovery to `start-recovery.ts`.

## Standing rules

Product code and tests only. Indicate record files stay uncommitted. FB-12 is the one model exception, and it is add-only. Commit through Lefthook (never `--no-verify`), whole files staged, one commit per item. Run gates one at a time; this Windows host gives false failures under load, so rerun a failure alone before calling it real. Never loosen lint, seams, `tsconfig`, tests or timeouts.
