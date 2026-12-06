// FB-12 (D70): approve, reject and validate carry the revision their actor saw; a mismatch is stale.
import type { PlanAction } from '../../../../modules/plans/index.ts';
import { act, at, b, check, draft, judge, owner, planId, router, seed, withDb } from './fixture.ts';

const seen = (action: object, rev: number) => ({ ...action, rev }) as unknown as PlanAction;

withDb((_path, connect) => {
  const first = connect();
  seed(first);
  check('setup: r1 submitted', act(first, router, { kind: 'submit' }).kind, 'done');
  const other = connect();
  other.save({ at, by: judge, baseRev: 1, draft: { ...draft, body: 'Unseen revision 2' }, incorporates: [], planId });

  const lateValidate = act(first, b, seen({ concerns: '', kind: 'validate', verdict: 'ready' }, 1));
  check('validate seen on r1 while r2 is current is stale', lateValidate.kind, 'stale');
  check('no validation recorded for r2', first.state().validations.filter((v) => v.rev === 2).length, 0);

  check('setup: r2 submitted', act(other, router, { kind: 'submit' }).kind, 'done');
  const lateApprove = act(first, owner, seen({ kind: 'approve' }, 1));
  check('approve seen on r1 while r2 is pending is stale', lateApprove.kind, 'stale');
  check('plan still pending, nothing approved', [first.state().plan.status, first.state().plan.approvedRev], ['pending_approval', null]);
  const lateReject = act(first, owner, seen({ kind: 'reject' }, 1));
  check('reject seen on r1 while r2 is pending is stale', lateReject.kind, 'stale');

  const approve = act(first, owner, seen({ kind: 'approve' }, 2));
  check('approve on the revision seen goes through', [approve.kind, first.state().plan.approvedRev], ['done', 2]);
});
