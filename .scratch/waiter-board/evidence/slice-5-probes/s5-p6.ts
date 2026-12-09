import assert from 'node:assert/strict';
import { runFinishedTrigger } from '../../../../modules/triggers/index.ts';
import { at, board, card, check, DRAFT, grantPlanner, judge, owner, plan, timers, withWorld } from './s5-fixture-b.ts';

const findings = [];
const scenarios = ['failed', 'concern', 'not_ready', 'changes_requested', 'new-question'] as const;
for (const scenario of scenarios) {
  await withWorld(async w => {
    const role = scenario === 'not_ready' ? 'verifier' : scenario === 'changes_requested' ? 'reviewer' : 'planner';
    const stepKey = role === 'reviewer' ? 'alpha' : null;
    const outcome = scenario === 'failed' || scenario === 'concern' ? scenario : 'clean';
    const concern = outcome === 'clean' ? null : 'planner could not resolve scope';
    const author = { kind: 'agent', sessionId: 'plannersession01' } as const;
    if (role !== 'planner') {
      assert.equal(w.plans.save({ at, baseRev: 0, by: author, draft: DRAFT, incorporates: [], planId: plan }).kind, 'created');
    }
    const actor = { kind: 'owner', id: owner.user.id } as const;
    const act = (by, action) => assert.equal(w.plans.act({ at, by, planId: plan, action }).kind, 'done');
    const step = (by, action) => {
      const expectedVersion = w.plans.loadState(plan).stepRuns.find(row => row.key === stepKey).version;
      assert.equal(w.plans.stepAct({ at, by, planId: plan, key: stepKey, expectedVersion, action }).kind, 'done');
    };
    if (role === 'reviewer') {
      act({ kind: 'agent', sessionId: 'verifiersession1' }, { kind: 'validate', rev: 1, verdict: 'ready', concerns: '' });
      act({ kind: 'router' }, { kind: 'submit' });
      act(actor, { kind: 'approve', rev: 1 });
      act(actor, { kind: 'hand_over', rev: 1 });
      step(author, { kind: 'start' });
      step(author, { kind: 'submit_for_review', prUrl: 'https://example.test/pr/1' });
    }
    const run = grantPlanner(w, role, role === 'planner' ? 0 : 1, stepKey);
    if (role === 'reviewer') {
      const reviewer = { kind: 'agent', sessionId: run.runId };
      step(reviewer, { kind: 'review_start' });
      step(reviewer, { kind: 'request_changes' });
    }
    if (scenario === 'not_ready') {
      const action = { concerns: 'Missing proof', kind: 'validate', rev: 1, verdict: 'not_ready' } as const;
      assert.equal(w.plans.act({ at, by: { kind: 'agent', sessionId: run.runId }, planId: plan, action }).kind, 'done');
    }
    if (scenario === 'new-question') {
      const action = { kind: 'question', options: ['A', 'B'], text: 'Which?' } as const;
      assert.equal(w.plans.act({ at, by: { kind: 'judge', sessionId: 'judgesession0001' }, planId: plan, action }).kind, 'done');
    }
    w.plans.finishRun({ at, concern, outcome, runId: run.runId });
    const trigger = runFinishedTrigger({ at, cardId: card, concern, machine: 'probe',
      outcome, planId: plan, role, stepKey, ...run });
    w.kitchen.insertEvent(trigger);
    let calls = 0;
    const router = judge(w, async () => {
      calls++;
      return { ok: true, moves: [{ kind: 'replan', brief: 'Replan after handback' }], sessionFile: null, tokens: 1 };
    });
    await router.start();
    let wakes = 0;
    const runtime = await board(w, timers(), { wakeJudge() { wakes++; router.notify(); } });
    try {
      runtime.planRouter.wake();
      await runtime.planRouter.idle();
      await router.idle();
      assert.equal(wakes, 1, 'setup: handback woke judge');
      assert.equal(calls, 1, 'setup: judge ran');
      const work = w.plans.listWork(plan).map(row => row.role);
      const dispositions = w.kitchen.listDispositions({ consumer: 'judge' }).map(d => d.outcome);
      const eligible = w.kitchen.eligibleDispatcherTriggers().length;
      const visibleReplies = w.chatStore.listEntriesAfter(card, 0).filter(e => e.authorId === 'waiter').length;
      console.log(JSON.stringify({ scenario, work, dispositions, eligible, visibleReplies }));
      findings.push({ scenario, visibleReplies });
    } finally { await router.stop(); await runtime.stop(); }
  });
}
check('AC3 dispatcher handbacks must leave a visible Waiter entry', findings,
  scenarios.map(scenario => ({ scenario, visibleReplies: 1 })));
