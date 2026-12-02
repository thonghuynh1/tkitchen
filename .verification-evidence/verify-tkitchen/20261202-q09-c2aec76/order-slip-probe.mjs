import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// W2 from the registered verify-tkitchen skill. Only the GitHub fetch boundary is faked.
const [root, world] = process.argv.slice(2).map((arg) => resolve(arg));
const home = join(world, 'home');
mkdirSync(home, { recursive: true });
const fake = pathToFileURL('C:/Hackathon/tkitchen/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs').href;
const cli = join(root, 'modules/cli/lib/adapters/main.ts');
const jar = new Map();
let child, base;
const log = (line) => console.log(JSON.stringify(line));
const timeout = 8000;

async function startBoard() {
  const env = { ...process.env, TKITCHEN_HOME: home, TKITCHEN_BOARD_PUBLIC_URL: '',
    TKITCHEN_GITHUB_CLIENT_ID: 'verify-client', TKITCHEN_GITHUB_CLIENT_SECRET: 'verify-secret',
    TKITCHEN_BOARD_OWNER_GITHUB_ID: '42', FAKE_GITHUB_USERS: JSON.stringify({ owner: [42, 'owner'], alice: [2, 'alice'] }),
    FAKE_GITHUB_LOG: join(world, 'fake-github.log') };
  child = spawn(process.execPath, ['--import', fake, cli, 'board', '--port', '0'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('board did not announce port')), timeout);
    let text = '';
    child.stdout.on('data', (chunk) => {
      appendFileSync(join(world, 'board.log'), chunk);
      text += chunk;
      const hit = /board at (http:\/\/\S+)/.exec(text);
      if (hit) { clearTimeout(timer); done(hit[1].replace(/\/$/, '')); }
    });
    child.stderr.on('data', (chunk) => appendFileSync(join(world, 'board.log'), chunk));
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('board exited: ' + code)); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
  });
  log({ cli, base, home });
}

async function stopBoard() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}

async function req(who, method, path, body) {
  const cookies = jar.get(who) ?? new Map();
  jar.set(who, cookies);
  const headers = { cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  for (const cookie of response.headers.getSetCookie()) {
    const [key, value] = cookie.split(';')[0].split('=');
    if (value) cookies.set(key, value); else cookies.delete(key);
  }
  const text = await response.text();
  const data = response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null;
  if (!path.startsWith('/v1/auth') && !path.includes('/invite')) log({ who, method, path, body, status: response.status, data });
  return { status: response.status, data, location: response.headers.get('location') };
}

async function login(who) {
  const start = await req(who, 'GET', '/v1/auth/github');
  assert.equal(start.status, 302);
  const state = new URL(start.location).searchParams.get('state');
  assert.equal((await req(who, 'GET', `/v1/auth/github/callback?code=${who}&state=${encodeURIComponent(state)}`)).status, 302);
  assert.equal((await req(who, 'GET', '/v1/me')).status, 200);
}

function read(file, query) {
  const db = new DatabaseSync(join(home, file), { readOnly: true });
  try { return db.prepare(query).all(); }
  finally { db.close(); }
}
const snapshot = () => ({ messages: read('board.db', 'SELECT * FROM messages ORDER BY id'),
  letters: read('board.db', 'SELECT * FROM waiter_delivery ORDER BY entry_id'),
  events: read('kitchen.db', 'SELECT * FROM event ORDER BY seq') });

const slip = 'probe_' + randomUUID();
let baseline, path, first;
async function assertRetry(label) {
  const repeat = await req('owner', 'POST', path, { text: '@waiter changed ' + label, orderSlip: slip });
  const after = snapshot();
  log({ label, before: baseline, after });
  assert.equal(repeat.status, 200, label + ' must return 200');
  assert.deepEqual(repeat.data, first.data);
  assert.deepEqual(after, baseline, label + ' must write nothing');
}

try {
  await startBoard();
  await login('owner');
  const card = await req('owner', 'POST', '/v1/cards', { title: 'Order slip QA' });
  assert.equal(card.status, 201);
  const cardId = card.data.card.id;
  path = '/v1/cards/' + cardId + '/messages';
  first = await req('owner', 'POST', path, { text: '@waiter original', orderSlip: slip });
  assert.equal(first.status, 201);
  assert.equal(Object.hasOwn(first.data.message, 'orderSlip'), false);
  const deadline = Date.now() + timeout;
  do {
    baseline = snapshot();
    if (baseline.letters[0]?.status === 'delivered' && baseline.events.length === 1) break;
    await delay(25);
  } while (Date.now() < deadline);
  assert.equal(baseline.messages.length, 1);
  assert.equal(baseline.letters.length, 1);
  assert.equal(baseline.letters[0].status, 'delivered');
  assert.equal(baseline.events.length, 1);
  assert.equal(baseline.events[0].source, 'board');
  assert.equal(baseline.events[0].id, createHash('sha256').update(`board-waiter\0${cardId}\0${first.data.message.id}`).digest('hex'));

  await assertRetry('same process');
  await stopBoard();
  await startBoard();
  await assertRetry('after board restart');
  for (const bad of [undefined, 'short', 'bad slip!', 12345678]) {
    const invalid = await req('owner', 'POST', path, { text: '@waiter invalid', orderSlip: bad });
    assert.deepEqual(invalid, { status: 400, data: { ok: false, error: 'invalid orderSlip' }, location: null });
    assert.deepEqual(snapshot(), baseline);
  }
  const invite = await req('owner', 'POST', `/v1/cards/${cardId}/invite`);
  await login('alice');
  assert.equal((await req('alice', 'POST', `/v1/invites/${invite.data.token}/redeem`)).status, 200);
  const otherAuthor = await req('alice', 'POST', path, { text: 'Alice', orderSlip: slip });
  assert.equal(otherAuthor.status, 201);
  const other = await req('owner', 'POST', '/v1/cards', { title: 'Other card' });
  const otherCard = await req('owner', 'POST', `/v1/cards/${other.data.card.id}/messages`, { text: 'Other card', orderSlip: slip });
  assert.equal(otherCard.status, 201);
  const final = snapshot();
  assert.equal(final.messages.length, 3);
  assert.deepEqual(final.letters, baseline.letters);
  assert.deepEqual(final.events, baseline.events);
  log({ verdict: 'PASS', final });
} finally {
  await stopBoard();
}
