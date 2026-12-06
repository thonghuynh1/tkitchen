import assert from 'node:assert/strict';
import { checkMoves, isLegal } from '../../../../modules/plans/index.ts';
import { check, router, seed, withDb } from './fixture.ts';

withDb((_path, connect) => {
  const store = connect();
  seed(store);
  const state = store.state();
  assert.deepEqual([state.plan.status, state.plan.currentRev, state.validations.length, state.questions.length], ['draft', 1, 0, 0]);
  const submit = { kind: 'submit' } as const;
  const legal = isLegal(state, submit, router);
  const single = checkMoves(state, [submit], 'router');
  const batch = checkMoves(state, [{ kind: 'verify' }, submit], 'router');
  console.log({ isLegalSubmit: legal, checkSubmit: single, checkVerifySubmit: batch });
  check('checkMoves does not credit a verify request with a ready verdict', batch.ok, false);
});
