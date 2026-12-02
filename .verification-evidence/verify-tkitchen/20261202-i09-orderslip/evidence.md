# Issue 09 Order slip evidence

Commits: a684128 (CONTEXT.md, captain-approved option B) on 4899c4f, then c2aec76 (issue 09).

## Red first
Before production changes: DST reported `[INV-008] browserResendsPost: entries for one Send=2`; HTTP returned 201 for both a repeat and a missing slip; upgrade fixture reported `no such column: order_slip`; browser sent no slip.

## Green
- `npx vitest run modules/board-http/tests/live-chat.test.ts` 9 passed. Repeat POST 201 then 200 with first entry, 1 messages row, 1 waiter_delivery row, 1 message_created frame. Missing/short/bad slip 400 invalid orderSlip, nothing written.
- `npx vitest run modules/chat/tests/` 9 passed. Slip unique per card and author; slice-1 board.db upgrades in place, 3 legacy rows unchanged with order_slip NULL, waiter_delivery exists, second open no-op.
- `npx vitest run modules/board-http/tests/web-e2e.test.ts` 4 passed. Composer reuses slip after dropped response, fresh slip after success.
- `DST_SEEDS=300 npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts` 300 delivered, 0 violations; ignore-slip mutant caught as INV-008; sim temp root empty.
- Formal: mailbox.mjs model pass; DST_SEED=7 trace (trace-7.jsonl in this folder) conformance PASS, 10 steps including browserResendsPost; slice-1 model.mjs pass.
- `npm run verify` at HEAD c2aec76 via worker run-check: exit 0 (format, lint, lint:guard, typecheck, seams, structure, npm test 260 passed, test:sim 25 passed incl. slice-1 board DST 200 seeds 0 violations, build:web).

## Captain decision
Lint conflict (orderSlip vs Trigger _Avoid_ "order") resolved by approved option B: CONTEXT.md Trigger _Avoid_ now reads "order as a name for a Trigger". No checker, baseline, or lint config was edited.
