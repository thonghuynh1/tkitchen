# Slice 3: router probes at `f8e0eff`

Commands ran from `F:/MyWork/tkitchen`. No product source or repository config edits. The probes use the real SQLite fixtures exported by `modules/judge/tests/router-world.ts`; `router.test.ts` and `router-faults.test.ts` have no exported helpers, so their drain/clock patterns were reused without importing and registering their suites.

**Command for every finding below** (private config because the normal one excludes `.verification-evidence/**`):

```sh
pnpm exec vitest run --config .verification-evidence/indicate-slice-3/probes/router/vitest.config.ts
```

Exit **1**: **9/9 probes failed at their intended behavioral assertions**; no setup assertion failed. Salient stdout below.

| Finding | Probe file / case | Observed output | Verdict and path |
|---|---|---|---|
| R1 — Deadline and archive abort | `router.probe.test.ts`, `R1` ×2 | After 10,001 ms of grace, both: `aSettled:false, aborted:true, runs:2, bLabel:"thinking"`. B was `received` and exactly one run had started before grace expired. | **CONFIRMED** on both paths. `modules/judge/lib/router.ts:223–229` releases unconditionally; `modules/judge/lib/adapters/pi-judge.ts:392–403` disposes only when the awaited turn returns. |
| R2 — Retry readiness | `router.probe.test.ts`, `R2` | Initial failure persisted `not_answered · waiter error`. After NotReady switch and Retry: `checks:1, runs:2, label:"replied"` rather than two checks, one run, and `no waiter on this host`. | **CONFIRMED**. `modules/judge/lib/router.ts:161–170,321–328` clears cached readiness only if already NotReady. |
| R3 — Deadline fence during SQLite lock wait | `deadline.probe.test.ts`, `R3` | Separate worker held `BEGIN IMMEDIATE`; valid reply moves entered apply with lock held at `00:00:00.999Z`, deadline `00:00:01.000Z`. Shared test clock crossed expiry before the worker unlocked; apply waited 128–143 ms across two runs and returned at test time `00:00:01.001Z`. `status:"applied", label:"replied", dispositions:1` instead of timeout with zero dispositions. | **CONFIRMED**. `modules/judge/lib/router.ts:592–602` samples before the transaction; `modules/triggers/lib/adapters/store.ts:102–119,280–284` checks that sample after obtaining the write lock. |
| R4 — Failed terminal projection | `router.probe.test.ts`, `R4` ×2 | Real board write lock yielded SQLite errcode `5` once; unlocked immediately afterward. Durable row was `not_answered`, `eligible:0`. **Without notify:** labels stayed `thinking` (model error) or `received` (NotReady). **With one more notify:** both still unchanged, including revisions. | **CONFIRMED**, with and without another notify. `modules/judge/lib/router.ts:201–213,340–368` persists before projecting; `modules/triggers/lib/adapters/store.ts:345` excludes the terminal row from drains. |
| R5 — Stale start compensation | `router.probe.test.ts`, `R5` | One-shot start failure saw a held card; compensation released the hold but the real board reset got errcode `5`. A new wake replied at rev 4. The old 1 s timer performed a successful reset (`resets:[5,"ok"]`): rev 5 label `received`, durable answer still `judged`, one disposition. | **CONFIRMED**. `modules/judge/lib/router.ts:476–509,525–526` retries the projection without checking whether a newer session answered. |
| R6a — `takeHold` throws | `router.probe.test.ts`, `R6 takeHold` | One real SQLite trigger error, removed immediately. With no external notify, after 375 s of stepped clock/backoffs: `label:"received", eligible:1, holds:0, slots:0, runs:0`. | **CONFIRMED**. `modules/judge/lib/router.ts:421–423` is outside start compensation; `:358–368` exits the drain on error without scheduling a retry. |
| R6b — Settlement write throws | `router.probe.test.ts`, `R6 applyJudgment` | One real SQLite trigger error, removed immediately. After the same window without external notify: `label:"thinking", state:"judging", session:"running", holds:1, slots:0, dispositions:0`. | **CONFIRMED**. `modules/judge/lib/router.ts:611–616` releases the slot despite failing to settle the durable session. |

**R1 spec check:** `.scratch/waiter-board/ledger.md:328` abbreviates the rule as “host slot held until idle / 10 s grace”; `:285` says “while an aborted session still runs upstream no other session starts on the host.” The full D39 in `.scratch/waiter-board/plans/03-waiter-reads-and-replies.md:63` says “host slot stays taken until the aborted session is idle (or disposed after 10 s), so two bridge sessions never overlap.” Timeout alone is not permission to release.

**Baseline checks:** `pnpm exec vitest run --project app modules/judge/tests/router.test.ts modules/judge/tests/router-faults.test.ts` passed 23/23. `pnpm run check` printed PASS for lint, types, seams, structure, knip, format, canaries, and tests; the invocation timed out at 180 s before a sim verdict or final result. `pnpm run check --job=web` passed separately.
