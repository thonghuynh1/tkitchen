# Issue 08 QA: Waiter mailbox

verdict: fail
commit:40ce500f15315ea5d11f2ba739ddedac76ec6594

## Blocking finding: restarting before the retry is due strands the letter

A member's `@waiter` post can stay pending indefinitely after a short Kitchen write lock and a board crash in the retry window. The restarted board is healthy, but no Waiter ping reaches the Kitchen until another wake, for example a second restart.

`modules/cli/lib/adapters/run.ts:231` wakes the deliverer once at startup. `modules/waiter/lib/deliverer.ts:65` asks for due letters only. `modules/chat/lib/adapters/sqlite-store.ts:164` excludes pending letters with a future `due_at`. The only timer is created in the failed-delivery path (`modules/waiter/lib/deliverer.ts:83`), so a restart before `due_at` discards the old timer and does not replace it. This breaks the issue's crash recovery contract and PRG-002.

### Reproduction and controls

`mailbox-probe.mjs` drives the real `tkitchen board` CLI on loopback at an ephemeral port with throwaway `TKITCHEN_HOME` directories. It uses the verification skill's fake GitHub boundary, real HTTP POSTs, real SQLite, and no `serve` process. Read-only queries provide the assertions. For the short-lock cases, a separate connection holds `BEGIN IMMEDIATE` long enough to force one failure, then rolls back without updating any data. Every spawned board process is killed in cleanup.

1. **Parent baseline**, `ed44c00e5c08ff00a85bc67abc9e4620f3574a50`, archived modules and package metadata in a disposable folder. The real same-route `@waiter` POST returned 201 with `mentionsWaiter: true`, but the parent had no `waiter_delivery` table and did not open `kitchen.db`. See `baseline.log`.
2. **Healthy pinned build.** Plain `hello` left zero letters. The mention saved one letter and one board event with the independently computed SHA-256 ID, board thread, actor, human flag, addressing, timestamp, text, channel, URL, machine and metadata. The letter was delivered in the POST window; an ordinary restart did not duplicate it.
3. **Short lock, no restart.** One failed write left a pending letter with attempts=1 and no ping. After releasing the lock, the scheduled retry delivered exactly one row without a new post. `delivered_at` was 19 ms after `due_at`.
4. **Same short lock, crash and restart.** The POST returned 201; the letter had attempts=1 and `due_at=2026-12-02T05:49:38.629Z`. The new board answered health **764 ms before** the retry was due. Two seconds after the deadline the letter was still `pending` and the query returned **zero** board rows. No further writes had been made. A second restart, after the deadline, delivered exactly one ping and marked the same letter `delivered`. The probe exited **2** for the product failure. See `treatment.log`, worker check receipt `adfd3659-01a2-414a-a08e-9c258b404a20`.

Run from the pinned worktree with its existing web build:

```text
node C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/20261202-q08-40ce500/mailbox-probe.mjs
```

## Other acceptance checks

| Check | Evidence |
| --- | --- |
| Atomic entry and letter, and no letter for plain text | Fresh focused Vitest run: 8 passed across `modules/chat/tests`, `modules/waiter/tests` and `modules/board-http/tests/waiter-ping.test.ts`. The chat tests cover pending with attempts=0 and rollback of the message when the letter insert fails. |
| Exactly one ping and settled fields | Fresh focused tests plus the real CLI probe. The focused test checks the `github:2` fixture; the CLI verified the independent `github:42` fixture and checked that a restart did not duplicate its event. |
| Real startup recovery | Already-due recovery passes on the real CLI, but recovery before `due_at` fails as above. The existing test named `pending letter is delivered on board start` calls `starter.wake()` itself (`modules/board-http/tests/waiter-ping.test.ts:232`), seeds a letter due in the past, and does not call `runBoard`. |
| Waiter DST and guards | Pinned gate replay: 300 seeds, 300 delivered, 0 reported violations. Fresh trace invocation also ran the guard test, whose four negative cases must each be caught. Limit: the runner replaces its virtual clock on reopening and `drain()` repeatedly calls `wake()` and advances time (`sim/runner/waiter-runner.ts:108,281`). The sweep can pass while startup fails to schedule its own retry. |
| DST cleanup | Fresh trace + guard invocation passed; direct inspection of `%TEMP%/tkitchen-waiter-sim` found zero entries. |
| Model conformance | Fresh trace test with `DST_SEED=7`, then the local formal CLI: nine steps conformed, exit 0. See `trace-7.jsonl` and `formal-trace.log`. This is a curated regression trace, not proof of the missed history: it calls `world.wake()` after advancing time, and projects the intermediate `deliverInsert` state after that call (`sim/runner/waiter-runner.ts:466-473`). |
| Git-only readers and Trigger storage | Fresh focused Vitest run: 5 passed across notices history, export and board Trigger storage. |
| Repository gate | All nine `npm run verify` constituents passed via the required `run-check` replays at the exact reviewed hash, including seams, 250 normal tests, 25 simulation tests and web build. See `gate-replay.log`. As instructed, did not rerun the nine proven commands fresh or bypass the replay by launching the outer npm script. |

## Repair proof

Recover both due and not-yet-due pending letters on startup. Add a regression that stops and restarts the real board before a persisted retry deadline and then waits for **one** board row with no manual wake, second restart, or new post. Make the simulation's restart and drain exercise that same rule instead of calling `wake()` from the oracle harness. Keep the existing short-lock and already-due recovery controls.

Poteto's Prove It Works principle led to driving the real board and inspecting persisted rows, instead of accepting the in-process startup test and model result as production proof. Throughput checkpoint: n/a, read-only investigation. No source edits or worktree changes.
