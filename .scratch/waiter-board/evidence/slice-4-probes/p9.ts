import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const source = 'modules/plans/lib/adapters/sqlite-plan-store.ts';
const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
const grep = execFileSync('git', ['grep', '-n', '-i', 'UPDATE plan_step_run', '--', source], { cwd, encoding: 'utf8' });
console.log(grep.trim());
const clauses = grep.trim().split('\n').map(line => line.split(/\bWHERE\b/i)[1] ?? '');
const withVersion = clauses.filter(clause => /\bversion\b/i.test(clause));
console.log(`Actual: ${withVersion.length}/${clauses.length} UPDATE WHERE clauses include version; expected: all`);
assert.equal(withVersion.length, clauses.length, 'expected version in the UPDATE WHERE predicate, not merely SET');
