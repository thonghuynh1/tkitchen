import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { openE2eStores } from '../../../../sim/runner/plans-move-e2e-board.ts';
import { CardService } from '../../../../modules/cards/index.ts';
import { JudgeRouter } from '../../../../modules/judge/index.ts';
import type { JudgePlans, JudgeRunner } from '../../../../modules/judge/index.ts';
import { buildJudgePlans } from '../../../../modules/cli/lib/adapters/board-judge.ts';
import { startBoardPlanRuntime } from '../../../../modules/cli/lib/adapters/board-plans.ts';
import { DRAFT } from '../../../../modules/board-http/tests/tk-fixture.ts';
import { userIdFromGithub } from '../../../../modules/identities/index.ts';
import { waiterPing, waiterPingId } from '../../../../modules/waiter/index.ts';

export { DRAFT, setImmediate as tick };
export const plan = 'plan-0001';
export const card = 'card-0001';
export const at = '2026-12-08T00:00:00.000Z';
export const owner = { isOwner: true, user: { githubId: 1, id: userIdFromGithub(1), login: 'owner' } } as const;
export const clock = { now: () => new Date(at) };
export const token = 'probe-worker-token';

export function timers() {
  const waits: { ms: number, resolve: () => void }[] = [];
  return {
    waits,
    sleep: (ms: number) => ms === 0 ? Promise.resolve() : new Promise<void>(resolve => waits.push({ ms, resolve })),
    fire(ms: number) {
      const index = waits.findIndex(wait => wait.ms === ms);
      assert(index >= 0, `setup: no timer for ${ms}`);
      waits.splice(index, 1)[0].resolve();
    },
  };
}

function open() {
  const dir = mkdtempSync(join(tmpdir(), 's5-indicate-b-'));
  let clockStep = 0;
  const stores = openE2eStores({ boardPath: join(dir, 'board.db'), kitchenPath: join(dir, 'kitchen.db') }, {
    currentClockStep: () => clockStep++, nextIso: () => at,
  });
  const { plans: getPlans, kitchen: getKitchen, chat: getChat, chatStore: getChatStore, ...rest } = stores;
  const plans = getPlans(), kitchen = getKitchen(), chat = getChat(), chatStore = getChatStore();
  const cards = new CardService({ clock, ids: { next: () => card }, store: rest.cardStore() });
  rest.identities().upsertUser(owner.user, Date.parse(at));
  assert(cards.createCard(owner, { title: 'Probe' }).ok, 'setup: card');
  assert.equal(plans.open({ at, by: { id: owner.user.id, kind: 'owner' }, cardId: card, id: plan, repo: null }), 'opened');
  let serial = 0;
  return { stores, plans, kitchen, chat, chatStore, cards, next: () => ++serial,
    close() {
      for (const store of [plans, kitchen, chatStore, rest.cardStore(), rest.identities()]) store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } };
}
export type World = ReturnType<typeof open>;
export async function withWorld(fn: (world: World) => Promise<void>) {
  const world = open();
  try { await fn(world); } finally { world.close(); }
}
export function ping(w: World, text: string) {
  const made = w.chat.postEntry(owner, { cardId: card, orderSlip: `slip-${w.next()}`, replyToId: null, text });
  assert(made.ok, 'setup: ping');
  const { id, seq } = made.entry;
  w.kitchen.insertEvent(waiterPing({ attempts: 0, authorId: owner.user.id, cardId: card, createdAt: at,
    dueAt: at, entryId: id, seq, status: 'pending', text }, 'probe'));
  return seq;
}
export function judge(w: World, run: JudgeRunner['run'], opts: { plans?: JudgePlans, scheduler?: ReturnType<typeof timers>, publish?: () => void } = {}) {
  return new JudgeRouter({
    caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 120000 }, cards: { isLive: key => key === card }, clock,
    ids: { next: () => `judgesession${String(w.next()).padStart(8, '0')}` },
    chat: { lines: () => w.chatStore.listEntriesAfter(card, 0).map(e => ({ ...e, at: e.createdAt, entryId: e.id })) },
    guide: 'Probe', labels: { setAnswer() {} }, owner: { login: () => 'owner' }, pingIdFor: waiterPingId,
    plans: opts.plans ?? buildJudgePlans(w.plans, () => {}), scheduler: opts.scheduler ?? timers(), store: w.kitchen,
    replies: { post(input) {
      const posted = w.chat.postWaiterEntry({ cardId: card, id: input.id, replyToId: input.replyToId, text: input.text });
      assert(posted.ok, 'setup: reply could not be saved');
      if (posted.inserted) opts.publish?.();
      return 'posted';
    } },
    runner: { check: async () => ({ ready: true, contextWindow: 128000, model: 'probe/fake' }), run },
  });
}
export function board(w: World, scheduler = timers(), opts = {}) {
  return startBoardPlanRuntime({ clock, scheduler, kitchenStore: w.kitchen, planStore: w.plans, chat: w.chat,
    launcher: { startRun: async () => ({ handle: 'probe-pid' }), checkRun: async () => 'running' },
    mint: () => ({ runId: `proberun${String(w.next()).padStart(8, '0')}`, token }),
    wakeJudge() {}, env: {}, machine: 'probe', ...opts });
}
export function grantPlanner(w: World, role = 'planner', rev = 0, stepKey = null) {
  const n = w.next();
  const runId = `proberun${String(n).padStart(8, '0')}`;
  const workId = `work-probe-${String(n).padStart(8, '0')}`;
  assert.equal(w.plans.enqueueWork({ at, brief: 'probe', executor: null, id: workId, planId: plan,
    requestedBy: 'probe', resumeFrom: null, rev, role, stepKey }).kind, 'queued');
  assert.equal(w.plans.claimNextWork({ at, maxRuns: 3, runId, token }).kind, 'claimed');
  w.plans.recordRunHandle(runId, 'probe-pid');
  return { runId, workId };
}
export async function request(url: string, path: string, body?: unknown) {
  const response = await fetch(`${url}/v1/tk/plans/${plan}/${path}`, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000),
  });
  return { status: response.status, body: await response.json() };
}
export function check(label: string, actual: unknown, expected: unknown) {
  console.log(label, 'actual:', JSON.stringify(actual), 'expected:', JSON.stringify(expected));
  assert.deepEqual(actual, expected, label);
}
