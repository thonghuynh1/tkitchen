import assert from 'node:assert/strict';
import { act, at, cardId, draft, judge, owner, planId, question, seed, withDb } from './fixture.ts';

withDb((_path, connect) => {
  const store = connect();
  seed(store);
  assert.equal(act(store, judge, { ...question, assumption: 'A' }).kind, 'done');
  const before = store.state();
  assert.equal(before.questions[0]?.assumption, 'A');
  const staleDraft = { ...draft, body: 'Implement using A' };
  assert.equal(act(store, owner, { kind: 'answer', number: 1, answer: 'B' }).kind, 'done');
  const replaced = store.state();
  assert.deepEqual([replaced.plan.currentRev, replaced.questions[0]?.answer, replaced.questions[0]?.incorporatedIn], [1, 'B', null]);
  const save = store.save({ at, by: judge, baseRev: before.plan.currentRev, draft: staleDraft, incorporates: [1], planId });
  const view = store.view(cardId);
  assert(view?.questions[0]);
  const { answer, incorporatedIn } = view.questions[0];
  const actions = view.actions.map(action => action.kind);
  const needRevise = actions.includes('revise');
  const correct = (incorporatedIn === null || save.kind === 'refused' || save.kind === 'conflict') && needRevise;
  const actual = { save, answer, incorporated_in: incorporatedIn, nextActions: actions };
  console.log(actual);
  assert(correct, `actual ${JSON.stringify(actual)} vs expected B not credited (or save refused) and nextActions contains revise`);
});
