import { DatabaseSync } from 'node:sqlite';
import { act, attempt, check, judge, planId, question, seed, withDb } from './fixture.ts';

withDb((path, connect, disconnect) => {
  let armed = false;
  let thrown = 0;
  const store = connect({ at(point) {
    if (armed && point === 'after-commit' && thrown === 0) {
      thrown++;
      throw Object.assign(new Error('injected busy after COMMIT'), { errcode: 5 });
    }
  } });
  seed(store);
  armed = true;
  const result = attempt(() => act(store, judge, question));
  disconnect(store);
  const reopened = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = reopened.prepare('SELECT number, text FROM plan_question WHERE plan_id = ? ORDER BY number').all(planId);
    console.log({ result, thrown, rowCount: rows.length, rows });
    check('injected faults and committed question rows', [thrown, rows.length], [1, 1]);
  } finally {
    reopened.close();
  }
});
