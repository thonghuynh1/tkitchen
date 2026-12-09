import assert from 'node:assert/strict';
import { buildJudgePlans } from '../../../../modules/cli/lib/adapters/board-judge.ts';
import { board, card, check, grantPlanner, judge, ping, plan, request, tick, timers, withWorld } from './s5-fixture-b.ts';

const results = [];
for (const point of ['marker', 'mechanical'] as const) {
  await withWorld(async w => {
    const scheduler = timers();
    let injected = 0;
    const errors: string[] = [];
    const runtime = await board(w, scheduler, { log: (line: string) => errors.push(line) });
    const mark = w.plans.markTriggerEmitted.bind(w.plans);
    const load = w.plans.loadState.bind(w.plans);
    const fault = new Error(`injected ${point} failure`);
    const uncaught: string[] = [];
    const observeResponseCrash = (error: NodeJS.ErrnoException) => {
      // Keep the probe alive to measure the lost wake; without this observer Node exits.
      if (point !== 'mechanical' || error.code !== 'ERR_STREAM_WRITE_AFTER_END' ||
          !error.stack?.includes('tk-server.ts')) throw error;
      uncaught.push(error.code);
    };
    process.on('uncaughtException', observeResponseCrash);
    try {
      await runtime.start();
      await runtime.planRouter.idle();
      const { runId } = grantPlanner(w);
      if (point === 'marker') {
        w.plans.markTriggerEmitted = (...args) => { if (injected++ === 0) throw fault; return mark(...args); };
      } else {
        w.plans.loadState = (...args) => { if (injected++ === 0) throw fault; return load(...args); };
      }
      const finished = await request(runtime.tkServer.url, 'work/finish', {});
      await tick();
      await runtime.planRouter.idle();
      assert.equal(finished.status, 200, 'setup: worker got successful finish response');
      assert.equal(injected, 1, 'setup: ordinary fault hit');
      assert.equal(w.plans.listRuns(plan).find(run => run.id === runId)?.outcome, 'clean', 'setup: finish committed');
      const count = () => ({ triggers: w.kitchen.listTriggers({ source: 'dispatcher' }).length,
        notes: w.chatStore.listEntriesAfter(card, 0).filter(e => e.authorId === 'waiter').length });
      const immediate = count();
      scheduler.fire(60_000);
      await tick();
      await runtime.planRouter.idle();
      const afterTimer = count();
      console.log(JSON.stringify({ point, immediate, afterTimer, errors, uncaught }));
      results.push({ point, immediate, afterTimer, uncaught });
    } finally { process.off('uncaughtException', observeResponseCrash); w.plans.markTriggerEmitted = mark; w.plans.loadState = load; await runtime.stop(); }
  });
}

for (const failPublication of [false, true]) {
  await withWorld(async w => {
    const timeline: string[] = [];
    const scheduler = timers();
    const runtime = await board(w, timers(), { launcher: {
      startRun: async () => { timeline.push('launch'); return { handle: 'probe-pid' }; }, checkRun: async () => 'running',
    } });
    const seq = ping(w, '@waiter please plan');
    const router = judge(w, async () => ({ ok: true, moves: [
      { kind: 'plan' }, { kind: 'reply', text: 'I will plan.', to: seq },
    ], sessionFile: null, tokens: 1 }), {
      scheduler,
      plans: buildJudgePlans(w.plans, () => { timeline.push('wake'); runtime.wakeDispatcher(); }),
      publish: () => {
        timeline.push('publish-attempt');
        if (failPublication) throw new Error('injected live publish failure');
        timeline.push('published');
      },
    });
    try {
      await runtime.start();
      await router.start();
      await tick();
      assert.equal(w.plans.listWork(plan).length, 1, 'setup: plan work committed');
      assert.equal(w.chatStore.listEntriesAfter(card, 0).filter(e => e.authorId === 'waiter').length, 1,
        'setup: Waiter entry committed');
      const beforeRetry = [...timeline];
      if (failPublication) scheduler.fire(1000);
      await router.idle();
      console.log(JSON.stringify({ failPublication, beforeRetry, timeline }));
      results.push({ failPublication, attemptedBeforeWake: beforeRetry.indexOf('publish-attempt') >= 0 &&
        beforeRetry.indexOf('wake') > beforeRetry.indexOf('publish-attempt'),
        launchedWithoutTick: beforeRetry.includes('launch') });
    } finally { await router.stop(); await runtime.stop(); }
  });
}

// S5_P8_SITE=marker|mechanical|publication judges one site (FB-8, FB-7, FB-9); unset judges all three.
const both = { triggers: 1, notes: 1 };
const site = process.env.S5_P8_SITE;
const siteOf = (r: { point?: string }) => r.point ?? 'publication';
const expected = [
  ...['marker', 'mechanical'].map(point => ({ point, immediate: both, afterTimer: both, uncaught: [] })),
  ...[false, true].map(failPublication => ({ failPublication, attemptedBeforeWake: true, launchedWithoutTick: true })),
];
check(`§2 committed changes are announced before wake, and still wake on ordinary failure${site ? ` (${site})` : ''}`,
  site ? results.filter(r => siteOf(r) === site) : results,
  site ? expected.filter(r => siteOf(r) === site) : expected);
