import assert from 'node:assert/strict';
import { DRAFT, PLAN, approveAndHandOver, grant, stepRun, tk, withTk } from '../../../../modules/board-http/tests/tk-fixture.ts';
import { judgeWorkId, replayPlanMoves } from '../../../../modules/judge/lib/plan-outbox.ts';
import { at, ok, privateTmp, runId, token } from './s5-fixture-a.ts';

const failures: string[] = [];
await privateTmp(async () => {
  for (const mode of ['fresh', 'resumed']) {
    await withTk(async world => {
      const planner = token(), impl = token(), reviewer = token(), rework = token();
      grant(world, { role: 'planner', stepKey: null, tag: '000101', token: planner });
      await ok(world, { route: 'plan/save', token: planner, body: { baseRev: 0, draft: DRAFT } });
      await ok(world, { route: 'work/finish', token: planner });
      approveAndHandOver(world);
      assert.equal(world.store.load(PLAN)?.handedOverRev, 1);
      const first = grant(world, { role: 'implementer', stepKey: 'alpha', tag: '000102', token: impl });
      await ok(world, { route: 'work/start', token: impl });
      assert.equal(stepRun(world, 'alpha').session, first);
      await ok(world, { route: 'step/update', token: impl, body: { action: 'submit_for_review', prUrl: 'https://example.invalid/pr/1' } });
      const sessionFile = 'implementer-session.jsonl';
      await ok(world, { route: 'work/finish', token: impl, body: { sessionFile } });
      assert.equal(stepRun(world, 'alpha').session, null);
      grant(world, { role: 'reviewer', stepKey: 'alpha', tag: '000103', token: reviewer });
      await ok(world, { route: 'work/start', token: reviewer });
      await ok(world, { route: 'step/validate', token: reviewer, body: { verdict: 'request_changes' } });
      await ok(world, { route: 'work/finish', token: reviewer });
      assert.equal(stepRun(world, 'alpha').status, 'changes_requested');
      const state = world.store.loadState(PLAN);
      assert(state);
      const sessionKey = 'judgesession-rework';
      const resumeFrom = mode === 'resumed' ? sessionFile : null;
      replayPlanMoves({ at, cardKey: state.plan.cardId, sessionKey, moves: [{ kind: 'rework', stepKey: 'alpha' }], plans: {
        act: input => world.store.act(input),
        loadStateForCard: () => world.store.loadState(PLAN),
        // The judge outbox defaults to a fresh run. Exercise the supported resume field too.
        enqueueWork: input => world.store.enqueueWork({ ...input, resumeFrom }),
      } });
      const nextRun = runId('000104');
      const claim = world.store.claimNextWork({ at, maxRuns: 3, runId: nextRun, token: rework });
      assert.equal(claim.kind, 'claimed');
      assert.equal(claim.work.id, judgeWorkId(sessionKey, 0));
      const start = await ok(world, { route: 'work/start', token: rework });
      assert.equal(start.resumeFrom, resumeFrom);
      const started = stepRun(world, 'alpha');
      const result = await tk(world, { route: 'step/update', token: rework, body: { action: 'rework' } });
      const after = stepRun(world, 'alpha');
      console.log(mode, JSON.stringify({ start: started.status, holder: started.session, status: result.status, error: result.body.error, after: after.status }));
      if (started.session !== nextRun || result.status !== 200 || after.status !== 'in_progress') failures.push(mode);
    });
  }
});
assert.deepEqual(failures, [], 'fresh and resumed rework runs must hold their step and be able to rework it');
