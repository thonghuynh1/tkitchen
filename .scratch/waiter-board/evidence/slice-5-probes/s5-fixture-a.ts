import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isRunId, isWorkId } from '../../../../modules/plans/index.ts';
import type { EnqueueWorkInput, RunId, WorkId } from '../../../../modules/plans/index.ts';
import { PLAN, tk } from '../../../../modules/board-http/tests/tk-fixture.ts';
import type { TkWorld } from '../../../../modules/board-http/tests/tk-fixture.ts';

export const at = '2026-12-08T00:00:00.000Z';
export const token = () => randomBytes(32).toString('hex');
export function runId(tag: string): RunId {
  const id = `runsession${tag}`;
  assert(isRunId(id));
  return id;
}
export function workId(tag: string): WorkId {
  const id = `work-${tag}`;
  assert(isWorkId(id));
  return id;
}
export async function privateTmp<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'tk-slice5-a-'));
  const keys = ['TMP', 'TEMP', 'TMPDIR'] as const;
  const old = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = dir;
  try {
    return await run(dir);
  } finally {
    for (const [index, key] of keys.entries()) {
      if (old[index] === undefined) delete process.env[key];
      else process.env[key] = old[index];
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
export function work(tag: string, over: Partial<EnqueueWorkInput> = {}): EnqueueWorkInput {
  return {
    at, brief: null, executor: null, id: workId(tag), planId: PLAN,
    requestedBy: `judgesession${tag}`, resumeFrom: null, rev: 1, role: 'implementer', stepKey: 'alpha', ...over,
  };
}
export async function ok(world: TkWorld, call: Parameters<typeof tk>[1]) {
  const result = await tk(world, call);
  assert.equal(result.status, 200, `setup ${call.route}: ${JSON.stringify(result.body)}`);
  return result.body;
}
