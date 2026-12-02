import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [base, head, dir] = process.argv.slice(2);
const world = join(dir, 'world');
const helper = '.verification-skills/verify-tkitchen/scripts/vt.mjs';
function vt(root, [verb, ...args]) {
  const out = spawnSync(process.execPath, [join(root, helper), verb, world, ...args], { cwd: root });
  assert.ifError(out.error);
  return out;
}
function ok(root, ...args) {
  const out = vt(root, args);
  assert.equal(out.status, 0, out.stderr.toString());
  return out.stdout;
}
function capture(root, name, ...args) {
  const out = vt(root, ['kt', '--', ...args]);
  writeFileSync(join(dir, name + '.stdout'), out.stdout);
  writeFileSync(join(dir, name + '.stderr'), out.stderr);
  console.log(name, 'exit', out.status);
  return out;
}
function parse(buffer) { return buffer.toString().trim().split(/\r?\n/).map(line => JSON.parse(line)); }
console.log(ok(head, 'doctor').toString().trim());
ok(head, 'branch', 'dev', 'C', 'main');
ok(head, 'branch', 'dev', 'B', 'C');
ok(head, 'bases', JSON.stringify({ C: 'main', B: 'C' }));
ok(head, 'kt', '--', 'round');
ok(head, 'commit', 'mate', 'C', '1');
ok(head, 'kt', '--', 'round');
const args = [['notices', '--history'], ['export', '--json']];
const git = args.map(cmd => capture(base, 'parent-git-' + cmd[0], ...cmd));
assert(git.every(x => x.status === 0));
assert.match(git[0].stdout.toString(), /base=C/);
const before = parse(git[1].stdout);
assert.equal(before[0].schema, 'tkitchen.export/1');
assert.equal(before.at(-1).events, 1);
const cursor = before.at(-1).cursor;
console.log('git-only SQL:', ok(head, 'sql', 'SELECT id, seq, source, meta FROM event ORDER BY seq').toString().trim());
console.log('git-only dispositions:', ok(head, 'sql', 'SELECT event_id, thread, outcome FROM disposition').toString().trim());

// Stage the future writer's valid input through the store API in the isolated fixture only.
const {KitchenStore} = await import(pathToFileURL(join(head, 'modules/triggers/adapters.ts')));
const store = new KitchenStore(join(world, 'home', 'kitchen.db'));
store.insertEvent({id: 'qa-ping', source: 'board', threads: ['card:qa'], actor: 'qa', human: true, addressed: 'waiter', at: '2026-01-01T00:01:00.000Z', text: '@waiter qa', channel: null, url: null, machine: 'qa', meta: {cardId: 'qa', entryId: 'qa-entry', seq: 1}});
assert.equal(store.hasEvent('qa-ping'), true);
console.log('mixed rows:', JSON.stringify(store.listTriggers().map(({source, meta}) => ({source, meta}))));
assert.deepEqual(store.listTriggers({source:'git'}).map(e=>e.source), ['git']);
assert.deepEqual(store.listTriggers({source:'board'}).map(e=>e.meta), [{cardId:'qa',entryId:'qa-entry',seq:1}]);
store.close();
console.log('mixed SQL:', ok(head, 'sql', 'SELECT id, seq, source, meta FROM event ORDER BY seq').toString().trim());
for (const [i, cmd] of args.entries()) {
  const old = capture(base, 'parent-mixed-' + cmd[0], ...cmd);
  assert.equal(old.status, 1);
  assert.match(old.stderr.toString(), /bad event meta/);
  const next = capture(head, 'head-mixed-' + cmd[0], ...cmd);
  assert.equal(next.status, 0);
  assert(next.stdout.equals(git[i].stdout), cmd[0] + ' stdout changed');
  console.log(cmd[0], 'stdout byte-identical:', next.stdout.length, 'bytes');
}
const resumed = capture(head, 'head-resume-export', 'export', '--json', '--after', cursor);
assert.equal(resumed.status, 0);
const lines = parse(resumed.stdout);
assert.deepEqual(lines.map(line => line.type), ['header', 'end']);
assert.equal(lines[0].reset, false);
assert.equal(lines[1].events, 0);
assert.equal(lines[1].cursor, cursor);
console.log('original git cursor accepted without reset; 0 additional events');
