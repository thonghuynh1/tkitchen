# Coding standards and review rules

`npm run verify` runs the mechanical checks: oxlint with a ratchet baseline (`npm run lint`), the lint config guard (`npm run lint:guard`), oxfmt, typecheck, dependency-cruiser seams and the module structure check (see [docs/MODULES.md](docs/MODULES.md)). The rules below are judgement calls no check can make; the reviewer applies them to every diff.

## 1. Crashes pass through catch blocks

A `catch` that records a failure, retries or returns an outcome must rethrow `ProcessCrash` (from `modules/platform`) first. Fault injection throws it where the real process would die; a catch that swallows it makes the simulator test a different program, where a crash becomes an ordinary failed try.

See the two catches in [deliverer.ts](modules/waiter/lib/deliverer.ts) and `CrashError` in [crash.ts](sim/faults/crash.ts). Found as FB-5 in [slice 2 feedback](.scratch/waiter-board/feedback-slice-2.md).

## 2. Commit, then announce, then wake

When a write both announces itself to clients and wakes background work for it:

- Announce the new entity before anything that can announce a later state of it, so every stream sees the create before its first status change.
- Wake the background work in a `finally` after the announce, so a failing announce cannot leave committed work without a wake until restart.

See `postEntry` in [service.ts](modules/chat/lib/service.ts) and its `onCreated` callback in [chat-routes.ts](modules/board-http/lib/adapters/chat-routes.ts). Found as FB-1 and its follow-up in [slice 2 feedback](.scratch/waiter-board/feedback-slice-2.md).
