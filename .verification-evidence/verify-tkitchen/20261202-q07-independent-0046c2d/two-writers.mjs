import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [repo, dir, role] = process.argv.slice(2);
const { KitchenStore } = await import(pathToFileURL(join(repo, 'modules/triggers/adapters.ts')));
const { baseMovedTrigger } = await import(pathToFileURL(join(repo, 'modules/triggers/index.ts')));
const db = join(dir, 'kitchen.db');
const at = '2026-01-01T00:00:00.000Z';
const git = baseMovedTrigger({repo: 'qa', base: 'main', oldHead: '0'.repeat(40), newHead: 'a'.repeat(40), children: ['topic'], at, machine: 'qa'});
const board = {id: 'qa-board-1', source: 'board', threads: ['card:qa'], actor: 'qa', human: true, addressed: 'waiter', at, text: '@waiter qa', channel: null, url: null, machine: 'qa', meta: {cardId: 'qa', entryId: 'qa-entry', seq: 1}};
const mark = name => writeFileSync(join(dir, name), '1');
function barrier(name) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const until = Date.now() + 3500;
  while (!existsSync(join(dir, name))) {
    if (Date.now() > until) throw Error('barrier timed out: ' + name);
    Atomics.wait(signal, 0, 0, 2);
  }
}
function child(name) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), repo, dir, name], {stdio: 'inherit'});
    p.once('error', reject);
    p.once('exit', code => code === 0 ? resolve() : reject(new Error(name + ' exited ' + code)));
  });
}

if (role === 'round') {
  const store = new KitchenStore(db);
  barrier('board-open');
  const heads = { *[Symbol.iterator]() {
    console.log('round: git row inserted inside applyRound, not yet committed');
    mark('round-uncommitted');
    barrier('board-selected-seq');
  }};
  store.applyRound({repo: 'qa', events: [git], dispositions: [], branchStates: [], heads, at});
  console.log('round: applyRound committed');
  mark('round-committed');
  store.close();
} else if (role === 'board') {
  const store = new KitchenStore(db);
  mark('board-open');
  barrier('round-uncommitted');
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function(sql) {
    if (sql.startsWith('INSERT OR IGNORE INTO event (')) {
      console.log('board: MAX(seq) already read; holding at INSERT prepare until round commits');
      mark('board-selected-seq');
      barrier('round-committed');
    }
    return prepare.call(this, sql);
  };
  store.insertEvent(board);
  console.log('board: insertEvent returned normally');
  store.close();
} else {
  mkdirSync(dir);
  const setup = new KitchenStore(db);
  console.log('setup:', JSON.stringify({journalMode: setup.journalMode(), busyTimeout: setup.busyTimeout(), userVersion: setup.userVersion()}));
  setup.close();
  await Promise.all([child('round'), child('board')]);
  const check = new KitchenStore(db);
  const rows = check.listEvents().map(({id, seq, source}) => ({id, seq, source}));
  const boardExists = check.hasEvent(board.id);
  console.log('final rows:', JSON.stringify(rows));
  console.log('final hasEvent(board):', boardExists);
  check.close();
  assert.deepEqual(rows.map(r => [r.seq, r.source]), [[1, 'git'], [2, 'board']], 'two distinct triggers must survive concurrent writes');
  assert.equal(boardExists, true);
}
