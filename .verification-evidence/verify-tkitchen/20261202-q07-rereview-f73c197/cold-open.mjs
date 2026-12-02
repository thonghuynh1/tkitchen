import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [repo, dir, id] = process.argv.slice(2);
const { KitchenStore } = await import(pathToFileURL(join(repo, 'modules/triggers/adapters.ts')));
const { baseMovedTrigger } = await import(pathToFileURL(join(repo, 'modules/triggers/index.ts')));
const at = '2026-01-01T00:00:00.000Z';
const git = baseMovedTrigger({ repo: 'qa', base: 'main', oldHead: '0'.repeat(40), newHead: 'a'.repeat(40), children: ['topic'], at, machine: 'qa' });
const board = { id: 'cold-board', source: 'board', threads: ['card:qa'], actor: 'qa', human: true, addressed: 'waiter', at, text: '@waiter qa', channel: null, url: null, machine: 'qa', meta: { cardId: 'qa', entryId: 'qa-entry', seq: 1 } };

if (id) {
  process.once('message', () => {
    let step = 'open';
    let store;
    try {
      store = new KitchenStore(join(dir, 'kitchen.db'));
      step = 'write';
      if (id === 'git') store.applyRound({ repo: 'qa', events: [git], dispositions: [], branchStates: [], heads: new Map(), at });
      else store.insertEvent(board);
      process.send({ id, pid: process.pid, ok: true, schema: store.userVersion() });
    } catch (e) {
      const location = e.stack?.split('\n').find(line => line.includes('KitchenStore'))?.trim();
      process.send({ id, pid: process.pid, ok: false, step, code: e.code, errcode: e.errcode, message: e.message, location });
    } finally {
      store?.close();
      process.disconnect();
    }
  });
  process.send('ready');
} else {
  mkdirSync(dir);
  const results = [];
  for (let i = 0; i < 8; i++) {
    const fixture = join(dir, 'start-' + i);
    assert(!existsSync(join(fixture, 'kitchen.db')), 'fixture must start without a database');
    const children = ['git', 'board'].map(role => fork(fileURLToPath(import.meta.url), [repo, fixture, role], { silent: true }));
    const ready = children.map(child => new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
    }));
    assert.deepEqual(await Promise.all(ready), ['ready', 'ready']);
    const finished = children.map(child => new Promise((resolve, reject) => {
      let result;
      child.once('message', message => { result = message; });
      child.once('exit', code => code === 0 && result ? resolve(result) : reject(Error('child exited ' + code)));
      child.once('error', reject);
    }));
    children.forEach(child => child.send('open-and-write'));
    const writers = await Promise.all(finished);
    const store = new KitchenStore(join(fixture, 'kitchen.db'));
    const rows = store.listTriggers().map(t => t.source).sort();
    store.close();
    const observed = { attempt: i, writers, rows };
    console.log(JSON.stringify(observed));
    results.push(observed);
  }
  const failures = results.filter(r => r.writers.some(w => !w.ok) || r.rows.length !== 2);
  console.log('cold-start failures:', failures.length + '/' + results.length);
  assert.equal(failures.length, 0, 'both processes must be able to open and write the shared database on first startup');
}
