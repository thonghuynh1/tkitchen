import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2]);
const home = join(root, 'home');
const repo = process.cwd();
mkdirSync(home, { recursive: true });
assert.notEqual(home.toLowerCase(), resolve(process.env.USERPROFILE, '.tkitchen').toLowerCase());
const urls = '.verification-skills/verify-tkitchen/scripts';
const board = spawn(process.execPath, ['--import', pathToFileURL(join(repo, urls, 'fake-github-fetch.mjs')).href,
  join(repo, 'modules/cli/lib/adapters/main.ts'), 'board', '--port', '0'], {
  cwd: repo,
  env: { ...process.env, TKITCHEN_HOME: home, TKITCHEN_BOARD_PUBLIC_URL: '',
    TKITCHEN_GITHUB_CLIENT_ID: 'verify-client', TKITCHEN_GITHUB_CLIENT_SECRET: 'verify-secret',
    TKITCHEN_BOARD_OWNER_GITHUB_ID: '42', FAKE_GITHUB_USERS: JSON.stringify({ owner: [42, 'owner'], alice: [2, 'alice'], bob: [99, 'bob'] }),
    FAKE_GITHUB_LOG: join(root, 'fake-github.log') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const exited = once(board, 'exit');
const log = (message) => console.log(JSON.stringify(message));
let listen;
let text = '';
const ready = new Promise((resolve) => { listen = resolve; });
board.stdout.on('data', (chunk) => {
  appendFileSync(join(root, 'board.log'), chunk);
  text += chunk;
  const match = /board at (http:\/\/\S+)/.exec(text);
  if (match) listen(match[1]);
});
board.stderr.on('data', (chunk) => appendFileSync(join(root, 'board.log'), chunk));
const cookies = new Map();
let base;
async function call(user, method, path, body) {
  const jar = cookies.get(user) ?? new Map();
  cookies.set(user, jar);
  const response = await fetch(base + path, {
    redirect: 'manual', method, signal: AbortSignal.timeout(18000),
    headers: { 'content-type': 'application/json', cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0];
    const split = pair.indexOf('=');
    jar.set(pair.slice(0, split), pair.slice(split + 1));
  }
  const raw = await response.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = raw; }
  log({ user, method, path: path.split('?')[0], status: response.status, body: path.startsWith('/v1/auth/') ? undefined : json });
  return { status: response.status, json, location: response.headers.get('location') };
}
async function signIn(user) {
  const start = await call(user, 'GET', '/v1/auth/github');
  const state = new URL(start.location).searchParams.get('state');
  const reply = await call(user, 'GET', `/v1/auth/github/callback?code=${user}&state=${encodeURIComponent(state)}`);
  assert.ok([302, 303].includes(reply.status));
  assert.equal((await call(user, 'GET', '/v1/me')).status, 200);
}
const row = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
let db, kitchen, lock;
let locking = false;
function release() {
  if (!locking) return;
  lock.exec('ROLLBACK');
  locking = false;
}
const read = (id) => db.prepare('SELECT * FROM waiter_delivery WHERE entry_id = ?').get(id);
const idFor = (card, entry) => createHash('sha256').update(`board-waiter\0${card}\0${entry}`).digest('hex');
const snapshot = () => ({ letters: row(db, 'waiter_delivery'), messages: row(db, 'messages'), events: row(kitchen, 'event') });
async function eventually(test, ms) {
  const deadline = performance.now() + ms;
  do {
    const value = test();
    if (value) return value;
    await delay(75);
  } while (performance.now() < deadline);
  throw new Error('timeout waiting for condition');
}
try {
  base = await Promise.race([ready, exited.then((v) => { throw new Error(`board exited ${v}`); }),
    delay(10000, undefined, { ref: false }).then(() => { throw new Error('board startup timeout'); })]);
  log({ node: process.version, repo, home, base, boardPid: board.pid });
  db = new DatabaseSync(join(home, 'board.db'), { readOnly: true });
  kitchen = new DatabaseSync(join(home, 'kitchen.db'), { readOnly: true });
  lock = new DatabaseSync(join(home, 'kitchen.db'));
  const journal = kitchen.prepare('PRAGMA journal_mode').get();
  assert.equal(journal.journal_mode, 'wal');
  log({ kitchenJournal: journal, usesServe: false, fault: 'BEGIN IMMEDIATE, then ROLLBACK. No row writes by this probe.' });
  for (const user of ['owner', 'alice', 'bob']) await signIn(user);
  const created = await call('owner', 'POST', '/v1/cards', { title: 'Independent retry drive' });
  assert.equal(created.status, 201);
  const card = created.json.card.id;
  const path = `/v1/cards/${card}/messages`;
  const invite = await call('owner', 'POST', `/v1/cards/${card}/invite`);
  assert.equal(invite.status, 200);
  assert.equal((await call('alice', 'POST', `/v1/invites/${invite.json.token}/redeem`)).status, 200);
  const rejected = async (user, method, target, status, error) => {
    const before = snapshot();
    const response = await call(user, method, target);
    assert.equal(response.status, status);
    assert.deepEqual(response.json, { ok: false, error });
    assert.deepEqual(snapshot(), before);
    log({ unchanged: true, status, tables: ['messages', 'waiter_delivery', 'event'] });
  };
  const post = async (body) => {
    const reply = await call('owner', 'POST', path, body);
    assert.equal(reply.status, 201);
    return reply.json.message.id;
  };
  lock.exec('BEGIN IMMEDIATE');
  locking = true;
  let at = performance.now();
  const timing = { text: '@waiter 21-second lock timing control', orderSlip: 'QA10-timing-control' };
  const tId = await post(timing);
  assert.equal(read(tId).status, 'pending');
  await delay(Math.max(0, 21000 - (performance.now() - at)));
  const timingBefore = read(tId);
  const timingRowsBefore = row(kitchen, 'event');
  log({ probe: 'W3 lock held over 15 s', lockedMs: Math.round(performance.now() - at), letter: timingBefore, events: timingRowsBefore });
  release();
  const firstTerminal = await eventually(() => read(tId).status !== 'pending' && read(tId), 12000);
  log({ probe: 'W3 no Retry after unlock', elapsedMs: Math.round(performance.now() - at), letter: firstTerminal, originalId: idFor(card, tId), events: row(kitchen, 'event') });
  assert.equal(row(kitchen, 'event').filter(({ id }) => id === idFor(card, tId)).length, firstTerminal.status === 'delivered' ? 1 : 0);

  const plainId = await post({ text: 'plain message', orderSlip: 'QA10-plain-msg' });
  await rejected('alice', 'POST', `${path}/${plainId}/waiter-retry`, 409, 'not retryable');
  await rejected('alice', 'POST', `${path}/entry-qa-missing/waiter-retry`, 409, 'not retryable');
  await rejected('owner', 'POST', `/v1/cards/card-qa-missing/messages/${tId}/waiter-retry`, 404, 'card not found');

  lock.exec('BEGIN IMMEDIATE');
  locking = true;
  at = performance.now();
  const long = { text: '@waiter continuous lock then Retry', orderSlip: 'QA10-retry-control' };
  const lId = await post(long);
  const retry = `${path}/${lId}/waiter-retry`;
  await rejected('alice', 'POST', retry, 409, 'not retryable');
  let previous;
  const failed = await eventually(() => {
    const letter = read(lId);
    if (letter.attempts !== previous || letter.status === 'failed') {
      previous = letter.attempts;
      log({ probe: 'continuous lock', elapsedMs: Math.round(performance.now() - at), letter });
    }
    return letter.status === 'failed' && letter;
  }, 49000);
  assert.equal(failed.attempts, 5);
  assert.ok(!row(kitchen, 'event').some(({ id }) => id === idFor(card, lId)));
  await rejected('bob', 'POST', retry, 403, 'forbidden');
  await rejected('owner', 'GET', retry, 405, 'method not allowed');
  release();
  const clicked = await call('alice', 'POST', retry);
  assert.equal(clicked.status, 202);
  assert.deepEqual(clicked.json, { ok: true, status: 'sending' });
  const after = await eventually(() => read(lId).status === 'delivered' && read(lId), 5000);
  assert.equal(after.attempts, 0);
  const events = row(kitchen, 'event').filter(({ id }) => id === idFor(card, lId));
  assert.equal(events.length, 1);
  assert.equal(events[0].source, 'board');
  assert.equal(row(db, 'messages').filter(({ id }) => id === lId).length, 1);
  log({ sameLetter: after, events });
  await rejected('alice', 'POST', retry, 409, 'not retryable');
  const replay = await call('owner', 'POST', path, long);
  assert.equal(replay.status, 200);
  assert.equal(replay.json.message.id, lId);
  assert.equal(row(kitchen, 'event').filter(({ id }) => id === idFor(card, lId)).length, 1);
  const archived = await call('owner', 'DELETE', `/v1/cards/${card}`);
  assert.ok([200, 204].includes(archived.status));
  await rejected('owner', 'POST', retry, 404, 'card not found');
  assert.equal(timingBefore.status, 'failed', 'W3/D23: by 21 s of real lock the absent ping should be failed, not pending');
} finally {
  release();
  for (const conn of [lock, kitchen, db]) conn?.close();
  board.kill();
  await exited;
  log({ stoppedBoardPid: board.pid });
}
