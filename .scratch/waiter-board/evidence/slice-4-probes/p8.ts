import { DatabaseSync } from 'node:sqlite';
import { SqlitePlanStore } from '../../../../modules/plans/adapters.ts';
import { attempt, check, tempDb } from './fixture.ts';

const db = tempDb();
const lock = new DatabaseSync(db.path);
let elapsedMs: number;
let result: ReturnType<typeof attempt<SqlitePlanStore>>;
try {
  lock.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE');
  const start = performance.now();
  result = attempt(() => new SqlitePlanStore(db.path));
  elapsedMs = Math.round(performance.now() - start);
  if ('returned' in result) result.returned.close();
} finally {
  lock.close();
}
const removal = attempt(() => db.clean());
const threw = 'threw' in result;
const busyError = threw && result.threw instanceof Error && 'errcode' in result.threw && result.threw.errcode === 5;
console.log({ elapsedMs, result, removed: 'returned' in removal, removal });
check('startup under exclusive lock: waits ~5s, throws SQLITE_BUSY, and releases file',
  [elapsedMs >= 4500, busyError, 'returned' in removal], [true, true, true]);
