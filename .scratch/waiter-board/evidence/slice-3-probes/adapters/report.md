# Slice 3 adapter probes — `f8e0eff`

Run from `F:/MyWork/tkitchen` (the command applies to every finding below; add `-t A1`, `-t A2`, etc. to isolate a finding):

```sh
pnpm exec vitest run --config .verification-evidence/indicate-slice-3/probes/adapters/vitest.config.ts --reporter=verbose
```

`run.log`: exit 1, **12 assertion failures, 1 pass**. The assertions express the desired behavior. All faults were reached; Pi was faked or intercepted before model access. The private config extends the root's shared config and includes only these probes. No product source changed.

| Finding | Probe file | Observed output and verdict |
| --- | --- | --- |
| A1 | `pi.test.ts` | **CONFIRMED.** `toolResult:"Decision recorded.", observed:"timeout", prompts:1, abortCalls:0, disposed:0`; manual release returned `ok:true` and `Done.`. `modules/judge/lib/adapters/pi-judge.ts:315–316,357–360` records the move but waits on `prompt()`/idle. D41's first-valid-decision rule is explicit in `.scratch/waiter-board/issues/20-real-pi-judge-and-host-setup.md:35`: “record the validated moves and end the session (no further turns).” |
| A2 | `pi.test.ts` | **CONFIRMED.** `abortedBeforeOpen:true`, outcome `aborted`, `abortCalls:1, disposed:1`, but `prompts:[["judge this"]]`. `pi-judge.ts:522,386–392,359` opens after the signal, calls abort, then prompts anyway. |
| A3 | `board.test.ts` | **CONFIRMED.** Real CLI/server/lock, fake `check()` held pending: `checks:1, runs:0, exit:"still waiting", elapsedMs:5010, locked:true` after SIGTERM. Only manual readiness release yielded `exit:0, locked:false`. `modules/cli/lib/adapters/run.ts:324–327` awaits startup ahead of the already-installed stop signal; `modules/judge/lib/router.ts:145` awaits readiness. |
| A4 | `pi.test.ts`, `router-chat.test.ts` | **CONFIRMED.** Each Pi injection was hit once: `check/open` returned `ready:false`; `run/open` and `run/prompt` returned `reason:"error"`; no identical rejection (`pi-judge.ts:496,523,361`). The standalone script's entry catch logged the identical crash and exited 1, but its import **resolved** (`scripts/judge-probe.ts:85–87`): crash consumed at the command boundary, not reported as success. Synchronous deadline `sleep(300000)` threw; `start()` resolved, `idle()` threw the identical crash, but `runnerStarts:1` (`router.ts:462–465`). |
| A5 | `router-chat.test.ts`, `board.test.ts` | **CONFIRMED** for both Chat Retry faults and CLI delivery label lookup. At `modules/chat/lib/service.ts:59–60`, the publisher and label lookup each threw the injected error after requeue (`status:"sending"`), with `wakeCalls:0`. In the actual CLI callback after Retry, the trigger committed (`committed:true, status:"received"`) but throwing label lookup yielded `notifyCalls:0` (`run.ts:204`, before the `try`). **RULED OUT** for the CLI delivery publisher itself: fault hit once, `notifyCalls:1`, protected by `run.ts:205–213`. |
| A6 | `router-chat.test.ts` | **CONFIRMED.** The nested ping by `bob` became `replied`, and its one response was correctly attached to `thread-root-001` but read only `"@alice a person must decide"` (`router.ts:620–625,640–646`). D45 includes both `reply` and `escalate` and requires the flattened answer to start `@<ping author login>` (`.scratch/waiter-board/ledger.md:262,334`); D32 separately says “escalate tags the owner” (`:268`). In this fixture the answer must therefore start `@bob` and also tag `@alice`. |

The separate `pnpm run check` initially failed only because another Vitest process held the coverage directory (`check.log`). On retry both tests and sim passed, but the command hit the 180 s limit and logged `RESULT: FAIL (web)` without web diagnostics (`check-retry.log`); web had passed on the first run.
