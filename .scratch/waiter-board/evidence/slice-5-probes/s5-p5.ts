import assert from 'node:assert/strict';
import { ProcessCrash } from '../../../../modules/platform/index.ts';
import { buildJudgePlans } from '../../../../modules/cli/lib/adapters/board-judge.ts';
import { board, check, DRAFT, grantPlanner, judge, ping, plan, request, tick, timers, withWorld } from './s5-fixture-b.ts';

await withWorld(async w => {
  const crash = new ProcessCrash('seed crash before committed plan move replay');
  const ports = buildJudgePlans(w.plans, () => {});
  const seq = ping(w, '@waiter please plan');
  const before = judge(w, async () => ({ ok: true, moves: [
    { kind: 'reply', text: 'I will plan.', to: seq }, { kind: 'plan', brief: 'Plan rev 1' },
  ], sessionFile: null, tokens: 1 }), { plans: { ...ports, enqueueWork() { throw crash; } } });
  await before.start();
  await assert.rejects(before.idle(), error => error === crash);
  await before.stop();
  assert.equal(w.kitchen.unpostedSessions().length, 1, 'setup: durable pending replay');
  assert.equal(w.plans.listWork(plan).length, 0, 'setup: plan move not applied');

  let inject = 0;
  const calls: string[] = [];
  const tim = timers();
  const later = ping(w, '@waiter another ping on the same card');
  const after = judge(w, async () => {
    calls.push(w.kitchen.unpostedSessions().length ? 'before replay' : 'after replay');
    return { ok: true, moves: [{ kind: 'reply', text: 'Saw the second ping.', to: later }], sessionFile: null, tokens: 1 };
  }, { scheduler: tim, plans: { ...ports, enqueueWork(input) {
    if (++inject === 1) throw new Error('injected startup replay busy');
    return ports.enqueueWork(input);
  } } });
  const startup = after.start();
  await tick();
  assert.equal(inject, 1, 'setup: first startup replay failed');
  assert(tim.waits.some(wait => wait.ms === 1000), 'setup: replay retry is held');
  assert.equal(w.kitchen.unpostedSessions().length, 1, 'setup: replay still pending');

  // The worker-write callback is a sibling boundary: it can mechanically queue verify while the retry is held.
  const runtime = await board(w);
  let verifierQueued: boolean;
  try {
    grantPlanner(w);
    const saved = await request(runtime.tkServer.url, 'plan/save', { baseRev: 0, draft: DRAFT });
    assert.deepEqual(saved, { status: 200, body: { kind: 'created', ok: true, rev: 1 } });
    verifierQueued = w.plans.listWork(plan).some(work => work.role === 'verifier');
  } finally { await runtime.stop(); }
  const early = calls.filter(stage => stage === 'before replay').length;
  tim.fire(1000);
  await startup;
  await after.idle();
  assert.equal(inject, 2, 'setup: replay retry succeeded');
  assert.equal(w.kitchen.unpostedSessions().length, 0);
  await after.stop();
  check('D74 judge calls and mechanical verify before replay', { early, verifierQueued }, { early: 0, verifierQueued: false });
});
