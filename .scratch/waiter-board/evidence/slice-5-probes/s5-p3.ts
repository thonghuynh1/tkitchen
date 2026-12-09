import assert from 'node:assert/strict';
import { PLAN, approveAndHandOver, withRouterEnv } from '../../../../modules/router/tests/plan-router-fixture.ts';
import { nextActions } from '../../../../modules/plans/index.ts';
import { isSessionId } from '../../../../modules/identities/index.ts';
import { at, privateTmp, runId, token } from './s5-fixture-a.ts';

const failures: string[] = [];
await privateTmp(async () => {
  for (const scenario of ['implementer-release', 'implementer-failed', 'reviewer-failed'] as const) {
    await withRouterEnv(env => {
      const { plans, router, judgeWakes } = env;
      approveAndHandOver(env);
      const key = 'step-a';
      const claim = (tag: string, role: 'implementer' | 'reviewer') => {
        const id = runId(tag);
        assert(isSessionId(id));
        const run = plans.claimNextWork({ at, maxRuns: 3, runId: id, token: token() });
        assert.equal(run.kind, 'claimed');
        assert.equal(run.work.role, role);
        assert(plans.startRun(id, { at, handle: null, sessionFile: null }));
        return { id, by: { kind: 'agent', sessionId: id } as const };
      };
      const current = () => {
        const state = plans.loadState(PLAN);
        assert(state && state.stepRuns[0]);
        return state;
      };
      const step = (by: Parameters<typeof plans.stepAct>[0]['by'], action: Parameters<typeof plans.stepAct>[0]['action']) => {
        const result = plans.stepAct({ at, by, action, key, planId: PLAN, expectedVersion: current().stepRuns[0].version });
        assert.equal(result.kind, 'done', JSON.stringify(result));
      };
      assert.deepEqual(router.onPlanWrite(PLAN).queued, [{ role: 'implementer', stepKey: key }]);
      assert.deepEqual(router.onPlanWrite(PLAN).queued, [], 'setup: repeated pass while work is open');
      const impl = claim('000201', 'implementer');
      step(impl.by, { kind: 'start' });
      let role = 'implementer', action = 'implement', expectedStatus = 'pending';
      if (scenario === 'reviewer-failed') {
        step(impl.by, { kind: 'submit_for_review', prUrl: 'https://example.invalid/pr/1' });
        assert(plans.finishRun({ at, concern: null, outcome: 'clean', runId: impl.id }));
        assert.deepEqual(router.onPlanWrite(PLAN).queued, [{ role: 'reviewer', stepKey: key }]);
        const reviewer = claim('000202', 'reviewer');
        step(reviewer.by, { kind: 'review_start' });
        assert(plans.finishRun({ at, concern: null, outcome: 'failed', runId: reviewer.id }));
        role = 'reviewer'; action = 'review'; expectedStatus = 'ready_for_review';
      } else {
        if (scenario === 'implementer-release') step(impl.by, { kind: 'release' });
        assert(plans.finishRun({ at, concern: null, outcome: scenario === 'implementer-release' ? 'clean' : 'failed', runId: impl.id }));
      }
      const state = current();
      assert.equal(state.stepRuns[0].status, expectedStatus);
      const listed = nextActions(state).find(item => item.kind === action && item.stepKey === key && item.takenBy === 'router');
      assert(listed, 'setup: action must be listed again');
      const relevant = () => plans.listWork(PLAN).filter(row => row.role === role && row.stepKey === key);
      assert.equal(relevant().length, 1);
      assert(['failed', 'finished'].includes(relevant()[0].status));
      const result = router.onPlanWrite(PLAN);
      const repeat = router.onPlanWrite(PLAN);
      const rows = relevant().map(({ id, status }) => ({ id, status }));
      console.log(scenario, JSON.stringify({ listed, queued: result.queued, repeat: repeat.queued, rows, judgeWakes: judgeWakes().length }));
      if (result.queued.length !== 1 || repeat.queued.length !== 0 || rows.length !== 2 || rows.filter(row => row.status === 'requested').length !== 1) failures.push(scenario);
    });
  }
});
assert.deepEqual(failures, [], 'D75: a newly available router action needs new work, without duplicating open work');
