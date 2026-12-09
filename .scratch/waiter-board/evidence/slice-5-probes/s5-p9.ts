import { closeE2eStores, openE2eStores } from '../../../../sim/runner/plans-move-e2e-board.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { at, check } from './s5-fixture-b.ts';

let attempts = 0, surfaced = false;
const fault = new Error('injected SQLite close failure');
const dir = mkdtempSync(join(tmpdir(), 's5-p9-'));
const stores = openE2eStores({ boardPath: join(dir, 'board.db'), kitchenPath: join(dir, 'kitchen.db') }, {
  currentClockStep: () => 0, nextIso: () => at,
});
const all = [stores.plans(), stores.kitchen(), stores.chatStore(), stores.cardStore(), stores.identities()];
const closed = new Set();
for (const store of all) {
  const close = store.close.bind(store);
  store.close = () => {
    attempts++;
    close();
    closed.add(store);
    if (store === all[0]) throw fault;
  };
}
try { closeE2eStores(stores); }
catch (error) { surfaced = error === fault || (error instanceof AggregateError && error.errors.includes(fault)); }
finally {
  for (const store of all) if (!closed.has(store)) store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
check('D77 all closes attempted and failure surfaced', { attempts, surfaced }, { attempts: 5, surfaced: true });
