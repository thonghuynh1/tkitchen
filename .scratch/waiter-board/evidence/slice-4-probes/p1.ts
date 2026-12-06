import assert from 'node:assert/strict';
import { applyStepAction } from '../../../../modules/plans/index.ts';
import { a, b, c, check, key, pr, seed, step, withDb } from './fixture.ts';

withDb((_path, connect) => {
  const store = connect();
  seed(store, true);
  assert.equal(step(store, a, pr).kind, 'done');
  assert.equal(step(store, b, { kind: 'review_start' }).kind, 'done');
  assert.equal(step(store, b, { kind: 'request_changes' }).kind, 'done');
  const before = store.run();
  const result = step(store, c, { kind: 'rework' });
  const after = store.run();
  const state = store.state();
  const submit = (by: typeof a) => applyStepAction(state, { action: pr, by, key, expectedVersion: after.version }).kind;
  console.log({ before, result: result.kind, after, submitA: submit(a), submitC: submit(c) });
  check('C rework result, version, holder, and independent submit attempts',
    [result.kind, after.version, after.session, submit(a), submit(c)],
    ['refused', before.version, a.sessionId, 'refused', 'refused']);
});
