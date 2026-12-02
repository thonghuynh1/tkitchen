import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repo = resolve(process.argv[2] ?? '.');
const evidence = import.meta.dirname;
const run = process.argv[3] ?? 'review';
const baseline = run === 'parent';
const fake = pathToFileURL('C:/Hackathon/tkitchen/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs').href;
const log = (label, value) => console.log(JSON.stringify({ label, value }));
const text = '@waiter can you look at this?';
const publicUrl = 'https://qa-board.example.test';
let child;
let base;
let cookie;
let home;

async function start() {
  child = spawn(process.execPath, ['--import', fake, join(repo, 'modules/cli/lib/adapters/main.ts'), 'board', '--port', '0', '--host', '127.0.0.1', '--public-url', publicUrl], {
    cwd: repo,
    env: { ...process.env, TKITCHEN_HOME: home, TKITCHEN_BOARD_PUBLIC_URL: '', TKITCHEN_GITHUB_CLIENT_ID: 'qa-client', TKITCHEN_GITHUB_CLIENT_SECRET: 'qa-secret', TKITCHEN_BOARD_OWNER_GITHUB_ID: '42', FAKE_GITHUB_USERS: '{"owner":[42,"owner"],"alice":[2,"alice"]}' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let address;
  child.stdout.on('data', chunk => {
    output += chunk;
    appendFileSync(join(home, 'board.log'), chunk);
    address = /board at (http:\/\/\S+)/.exec(output)?.[1];
  });
  child.stderr.on('data', chunk => appendFileSync(join(home, 'board.log'), chunk));
  await until(() => {
    if (child.exitCode !== null) throw Error(`board exited ${child.exitCode}: ${output}`);
    return address;
  }, 4000);
  base = address.replace(/\/$/, '');
  assert.equal((await fetch(base + '/v1/health', { signal: AbortSignal.timeout(3000) })).status, 200);
  log('board ready', { base, pid: child.pid, at: new Date().toISOString() });
}

async function stop() {
  const old = child;
  child = undefined;
  if (!old || old.exitCode !== null || old.signalCode !== null) return;
  const exit = once(old, 'exit');
  old.kill('SIGKILL');
  await exit;
  log('board killed', { pid: old.pid, at: new Date().toISOString() });
}

async function until(f, ms) {
  const deadline = Date.now() + ms;
  do {
    const v = f();
    if (v) return v;
    await delay(12);
  } while (Date.now() < deadline);
  throw Error(`condition did not hold within ${ms} ms`);
}

const jar = res => res.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
async function signIn(person) {
  const begin = await fetch(base + '/v1/auth/github?returnTo=%2F', { redirect: 'manual' });
  assert.equal(begin.status, 302);
  const state = new URL(begin.headers.get('location')).searchParams.get('state');
  const callback = await fetch(base + `/v1/auth/github/callback?code=${person}&state=${encodeURIComponent(state)}`, { redirect: 'manual', headers: { cookie: jar(begin) } });
  assert.equal(callback.status, 302);
  const session = jar(callback);
  assert.match(session, /tkitchen_session=/);
  return session;
}

async function post(path, data, status = 201) {
  const res = await fetch(base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(8500) });
  const body = await res.json();
  log('POST ' + path, { status: res.status, body });
  assert.equal(res.status, status);
  return body;
}

function rows(db, sql, ...params) {
  const conn = new DatabaseSync(join(home, db + '.db'), { readOnly: true });
  try { return conn.prepare(sql).all(...params); } finally { conn.close(); }
}
const letters = () => rows('board', 'SELECT * FROM waiter_delivery ORDER BY entry_id');
const pings = () => rows('kitchen', "SELECT * FROM event WHERE source = 'board' ORDER BY seq");

for (const scenario of baseline ? ['plain-and-mention'] : ['healthy', 'short-lock-no-restart', 'short-lock-restart-before-due']) {
  mkdirSync(join(evidence, run), { recursive: true });
  home = mkdtempSync(join(evidence, run, scenario + '-'));
  log('scenario', { scenario, repo, home });
  try {
    await start();
    cookie = await signIn('owner');
    const { card } = await post('/v1/cards', { title: 'QA issue 08' });
    const messages = '/v1/cards/' + card.id + '/messages';
    const { message: plain } = await post(messages, { text: 'hello' });
    if (baseline) {
      const tables = rows('board', "SELECT name FROM sqlite_master WHERE type='table' AND name='waiter_delivery'");
      const posted = await post(messages, { text });
      assert.equal(posted.message.mentionsWaiter, true);
      assert.equal(tables.length, 0);
      assert.equal(existsSync(join(home, 'kitchen.db')), false);
      log('baseline', { waiterDeliveryTables: tables.length, kitchenFileExists: false });
      continue;
    }
    assert.equal(plain.mentionsWaiter, false);
    assert.equal(letters().length, 0);

    let posted;
    if (scenario === 'healthy') {
      posted = await post(messages, { text });
    } else {
      const locker = new DatabaseSync(join(home, 'kitchen.db'));
      try {
        locker.exec('BEGIN IMMEDIATE');
        posted = await post(messages, { text });
        const current = letters();
        log('letter after failed insert with lock held', current);
        assert.equal(current.length, 1);
        assert.equal(current[0].status, 'pending');
        assert.equal(current[0].attempts, 1);
        assert.equal(pings().length, 0);
      } finally {
        locker.exec('ROLLBACK');
        locker.close();
      }
      if (scenario === 'short-lock-restart-before-due') {
        const due = Date.parse(letters()[0].due_at);
        await stop();
        await start();
        const startupCheck = Date.now();
        assert(startupCheck < due, `inconclusive: board readiness came ${startupCheck - due} ms after due_at`);
        log('restart happened before due_at', { dueAt: new Date(due), checkedAt: new Date(startupCheck), marginMs: due - startupCheck });
        await delay(due - startupCheck + 2000);
        log('after due_at plus two seconds, with no further writes', { letter: letters(), pings: pings() });
        if (pings().length === 0 && letters()[0].status === 'pending') {
          await stop();
          await start();
          await until(() => pings().length === 1, 750);
          log('second restart after due_at needs no post', { letter: letters(), pings: pings() });
          process.exitCode = 2;
        }
      } else {
        await until(() => pings().length === 1, 1700);
      }
    }
    const { message: entry } = posted;
    assert.equal(entry.mentionsWaiter, true);
    const found = pings();
    assert.equal(found.length, 1);
    const row = found[0];
    const { id, source, actor, human, addressed, at, channel, url, machine } = row;
    assert.deepEqual({ id, source, actor, human, addressed, at, channel, url, machine }, {
      id: createHash('sha256').update(`board-waiter\0${card.id}\0${entry.id}`).digest('hex'),
      source: 'board', actor: 'github:42', human: 1, addressed: 'direct', at: entry.createdAt,
      channel: null, url: null, machine: hostname(),
    });
    assert.equal(row.text, text);
    assert.deepEqual(JSON.parse(row.threads), ['board:' + card.id]);
    assert.deepEqual(JSON.parse(row.meta), { cardId: card.id, entryId: entry.id, seq: entry.seq });
    assert.equal(letters().length, 1);
    assert.equal(letters()[0].status, 'delivered');
    log('verified final ping and letter', { row, letter: letters()[0] });
    if (scenario === 'healthy') {
      await stop();
      await start();
      assert.deepEqual(pings(), found);
      log('restart does not duplicate delivered ping', pings().length);
    }
  } finally {
    await stop();
  }
}
