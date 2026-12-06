import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPlanId } from '../../../../modules/plans/index.ts';
import type { Actor, PlanAction, PlanDraft, PlanStoreFaults, StepAction } from '../../../../modules/plans/index.ts';
import { SqlitePlanStore } from '../../../../modules/plans/adapters.ts';
import { isCardId } from '../../../../modules/cards/index.ts';
import { isSessionId, userIdFromGithub } from '../../../../modules/identities/index.ts';

export const at = '2026-12-05T00:00:00.000Z';
const rawPlan = 'plan-0001';
const rawCard = 'card-0001';
assert(isPlanId(rawPlan) && isCardId(rawCard));
export const planId = rawPlan;
export const cardId = rawCard;
export const owner = { kind: 'owner', id: userIdFromGithub(1) } as const;
export const router = { kind: 'router' } as const;
function session(value: string) {
  assert(isSessionId(value));
  return value;
}
export const judge = { kind: 'judge', sessionId: session('judgesession0001') } as const;
function agent(id: string) {
  return { kind: 'agent', sessionId: session(id) } as const;
}
export const a = agent('agentsession00001');
export const b = agent('agentsession00002');
export const c = agent('agentsession00003');
export const key = 'alpha';
export const draft: PlanDraft = {
  body: 'Revision 1', steps: [{ key, title: 'Alpha', repo: null, dependsOn: [], substeps: [] }],
};
export const pr = { kind: 'submit_for_review', prUrl: 'https://example.invalid/pr/1' } as const;
export const question = { kind: 'question', text: 'Which?', options: ['A', 'B'] } as const;

export class ProbeStore extends SqlitePlanStore {
  state() {
    const plan = this.load(planId);
    assert(plan, 'setup: plan missing');
    return this.readLifecycle(plan);
  }
  run() {
    const run = this.state().stepRuns.find(step => step.key === key);
    assert(run, 'setup: step run missing');
    return run;
  }
}

export function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'tkitchen-slice4-'));
  return { path: join(dir, 'kitchen.db'), clean: () => rmSync(dir, { recursive: true, force: true }) };
}
export function withDb(probe: (
  path: string,
  connect: (faults?: PlanStoreFaults) => ProbeStore,
  disconnect: (store: ProbeStore) => void,
) => void) {
  const db = tempDb();
  const stores = new Set<ProbeStore>();
  try {
    probe(db.path, faults => {
      const store = new ProbeStore(db.path, faults);
      stores.add(store);
      return store;
    }, store => {
      if (stores.delete(store)) store.close();
    });
  } finally {
    for (const store of stores) store.close();
    db.clean();
  }
}
export function act(store: ProbeStore, by: Actor, action: PlanAction) {
  return store.act({ action, at, by, planId });
}
export function step(store: ProbeStore, by: Actor, action: StepAction, expectedVersion = store.run().version) {
  return store.stepAct({ action, at, by, expectedVersion, key, planId });
}
export function seed(store: ProbeStore, handed = false) {
  assert.equal(store.open({ at, by: owner, cardId, id: planId, repo: null }), 'opened');
  assert.deepEqual(store.save({ at, by: judge, baseRev: 0, draft, incorporates: [], planId }), { kind: 'created', rev: 1 });
  if (!handed) return;
  assert.equal(act(store, router, { kind: 'submit' }).kind, 'done');
  assert.equal(act(store, owner, { kind: 'approve', rev: 1 }).kind, 'done');
  assert.equal(act(store, owner, { kind: 'hand_over', rev: 1 }).kind, 'done');
  assert.equal(step(store, a, { kind: 'start' }).kind, 'done');
}
export function check(label: string, actual: unknown, expected: unknown) {
  console.log(label, 'actual:', JSON.stringify(actual), 'expected:', JSON.stringify(expected));
  assert.deepEqual(actual, expected, `${label}: actual ${JSON.stringify(actual)} vs expected ${JSON.stringify(expected)}`);
}
export function attempt<T>(run: () => T) {
  try { return { returned: run() } as const; }
  catch (error) { return { threw: error } as const; }
}
