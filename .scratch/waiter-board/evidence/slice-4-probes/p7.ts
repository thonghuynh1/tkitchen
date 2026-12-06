import { act, attempt, check, judge, question, seed, withDb } from './fixture.ts';

// Same Error shape as the platform ProcessCrash; only plans/ids imports are allowed here.
class ProcessCrash extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessCrash';
  }
}

const actual = [];
for (const phase of ['after-begin', 'before-commit'] as const) {
  withDb((_path, connect, disconnect) => {
    let armed = false;
    const crash = new ProcessCrash(`injected crash at ${phase}`);
    const store = connect({ at(point) { if (armed && point === phase) throw crash; } });
    seed(store);
    const before = store.state();
    armed = true;
    const result = attempt(() => act(store, judge, question));
    disconnect(store);
    const state = connect().state();
    actual.push({ phase, sameObject: 'threw' in result && result.threw === crash,
      unchanged: JSON.stringify(state) === JSON.stringify(before), rowCount: state.questions.length });
    console.log(phase, result);
  });
}
check('crash both escapes by identity and leaves no persisted changes', actual,
  ['after-begin', 'before-commit'].map(phase => ({ phase, sameObject: true, unchanged: true, rowCount: 0 })));
