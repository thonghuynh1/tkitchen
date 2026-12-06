import { isLegal } from '../../../../modules/plans/index.ts';
import { a, check, key, pr, seed, step, withDb } from './fixture.ts';

withDb((_path, connect) => {
  const store = connect();
  seed(store, true);
  const state = store.state();
  const version = store.run().version;
  // Pass the real payload/version as extra keys: PlanCommand does not declare either.
  function compare(prUrl: string, expectedVersion: number) {
    const action = { ...pr, prUrl };
    const command = { ...action, stepKey: key, expectedVersion };
    const legal = isLegal(state, command, a);
    const result = step(store, a, action, expectedVersion);
    return { command, legal, result: result.kind === 'done' ? { kind: result.kind } : result };
  }
  // Try stale first so even a buggy write on the empty payload cannot affect the stale case.
  const stale = compare(pr.prUrl, version - 1);
  const empty = compare('', version);
  console.log({ version, empty, stale });
  check('isLegal verdicts match stepAct for empty URL and stale version',
    [empty.legal.ok, stale.legal.ok], [empty.result.kind === 'done', stale.result.kind === 'done']);
});
