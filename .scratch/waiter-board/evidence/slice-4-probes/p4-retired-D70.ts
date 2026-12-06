import assert from 'node:assert/strict';
import type { PlanAction, PlanCommand } from '../../../../modules/plans/index.ts';
import { act, at, draft, judge, owner, planId, router, seed, withDb } from './fixture.ts';

withDb((_path, connect) => {
  const first = connect();
  seed(first);
  assert.equal(act(first, router, { kind: 'submit' }).kind, 'done');
  const seen = first.state().plan;
  assert.deepEqual([seen.status, seen.currentRev], ['pending_approval', 1]);
  const other = connect();
  assert.deepEqual(other.save({ at, by: judge, baseRev: 1, draft: { ...draft, body: 'Unseen revision 2' }, incorporates: [], planId }), { kind: 'created', rev: 2 });
  assert.equal(other.state().plan.status, 'draft');
  assert.equal(act(other, router, { kind: 'submit' }).kind, 'done');
  const pending = other.state().plan;
  assert.deepEqual([pending.status, pending.currentRev], ['pending_approval', 2]);
  const approve = { kind: 'approve' } satisfies PlanAction & PlanCommand;
  const outcome = act(first, owner, approve);
  const { plan, decisions } = first.state();
  console.log('INFO', { seenRev: seen.currentRev, pendingRev: pending.currentRev, result: outcome.kind,
    approvedRev: plan.approvedRev, decision: decisions.at(-1),
    approveType: 'PlanAction and PlanCommand: { readonly kind: "approve" }; no expected revision' });
});
