import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { userIdFromGithub } from '../../../../modules/identities/index.ts';
import { isCardId } from '../../../../modules/cards/index.ts';
import { JudgeRouter } from '../../../../modules/judge/index.ts';
import { SqlitePlanStore } from '../../../../modules/plans/adapters.ts';
import { KitchenStore } from '../../../../modules/triggers/adapters.ts';
import { ProcessCrash } from '../../../../modules/platform/index.ts';
import { PLAN } from '../../../../modules/board-http/tests/tk-fixture.ts';
import { at, privateTmp, runId, token, work } from './s5-fixture-a.ts';

const failures: string[] = [];
await privateTmp(async dir => {
  for (const scenario of ['coalesced-retry', 'coalesced-restart', 'direct-restart', 'still-open-restart']) {
    const path = join(dir, `${scenario}.db`);
    const kitchen = new KitchenStore(path), plans = new SqlitePlanStore(path);
    const cardId = 'card-outbox-0001';
    assert(isCardId(cardId));
    const owner = userIdFromGithub(1);
    const pingId = 'ping-outbox-0001', entryId = 'entry-ping-000001';
    let replies = 0, attempts = 0, judges = 0, seq = 0, tick = 0;
    const enqueues: { requestedBy: string; kind: string; id: string | null }[] = [];
    let beforeFinish: unknown;
    const planner = work('original-0001', { role: 'planner', stepKey: null, rev: 0 });
    const finish = () => {
      const id = runId('000301');
      const claim = plans.claimNextWork({ at, maxRuns: 3, runId: id, token: token() });
      const ended = claim.kind === 'claimed' && plans.finishRun({ at, concern: null, outcome: 'clean', runId: id });
      return { claimed: claim.kind === 'claimed' ? claim.work.id : null, ended };
    };
    let finished: ReturnType<typeof finish> | undefined;
    const rows = () => plans.listWork(PLAN).map(({ id, requestedBy, status }) => ({ id, requestedBy, status }));
    const build = () => new JudgeRouter({
      caps: { maxParallel: 2, maxPerHour: 10, timeoutMs: 60_000 },
      clock: { now: () => new Date(Date.parse(at) + ++tick * 1000) },
      ids: { next: () => `judgesession${String(++seq).padStart(8, '0')}` },
      scheduler: { sleep: delay => delay === 60_000 ? setTimeout(delay, undefined, { ref: false }) : setTimeout(delay === 0 ? 0 : 1) },
      cards: { isLive: () => true },
      chat: { lines: () => [{ at, authorLogin: 'owner', entryId, replyToId: null, seq: 1, text: '@waiter draft a plan' }] },
      guide: 'Be helpful.', labels: { setAnswer: () => {} }, owner: { login: () => 'owner' }, pingIdFor: () => pingId,
      plans: {
        act: input => plans.act(input),
        enqueueWork: input => {
          const result = plans.enqueueWork(input);
          enqueues.push({ requestedBy: input.requestedBy, kind: result.kind, id: 'work' in result ? result.work.id : null });
          return result;
        },
        loadStateForCard: () => plans.loadState(PLAN),
      },
      replies: { post: () => {
        if (++attempts === 1) {
          beforeFinish = { rows: rows(), pending: kitchen.unpostedSessions().length };
          if (scenario === 'coalesced-retry') {
            finished = finish();
            throw new Error('transient reply post failure');
          }
          throw new ProcessCrash('probe: after work replay, before reply post');
        }
        replies++;
        return 'posted';
      } },
      runner: {
        check: async () => ({ contextWindow: 128_000, model: 'fake/model', ready: true }),
        run: async () => {
          judges++;
          return { moves: [{ kind: 'reply', text: 'Drafting.', to: 1 }, { kind: 'plan', brief: 'Draft.' }], ok: true, sessionFile: null, tokens: 42 };
        },
      },
      store: kitchen,
    });
    const routers: JudgeRouter[] = [];
    try {
      assert.equal(plans.open({ at, by: { kind: 'owner', id: owner }, cardId, id: PLAN, repo: null }), 'opened');
      if (scenario !== 'direct-restart') assert.equal(plans.enqueueWork(planner).kind, 'queued');
      kitchen.insertEvent({ actor: owner, addressed: 'direct', at, channel: null, human: true, id: pingId, machine: 'host',
        meta: { cardId, entryId, seq: 1 }, source: 'board', text: '@waiter draft a plan', threads: [`board:${cardId}`], url: null });
      const run = async () => {
        const router = build();
        routers.push(router);
        await router.start();
        await router.idle();
      };
      if (scenario === 'coalesced-retry') await run();
      else {
        await assert.rejects(run, ProcessCrash);
        assert.equal(kitchen.unpostedSessions().length, 1);
        if (scenario !== 'still-open-restart') finished = finish();
        await run();
      }
      assert.equal(judges, 1, 'setup: replay must not call a second judge');
      assert.equal(attempts, 2, 'setup: reply must reach replay');
      assert.equal(replies, 1);
      assert.equal(kitchen.unpostedSessions().length, 0);
      assert.equal(enqueues[0].kind, scenario === 'direct-restart' ? 'queued' : 'existing');
      if (scenario !== 'still-open-restart') assert.deepEqual(finished, { claimed: enqueues[0].id, ended: true });
      const after = rows();
      console.log(scenario, JSON.stringify({ beforeFinish, finished, enqueues, after, replies, judges }));
      if (after.length !== 1) failures.push(scenario);
    } finally {
      for (const router of routers) await router.stop();
      plans.close();
      kitchen.close();
    }
  }
});
assert.deepEqual(failures, [], 'D74: a committed work move must not enqueue again after successful coalescing');
