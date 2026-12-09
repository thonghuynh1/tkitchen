import assert from 'node:assert/strict';
import { ProcessCrash } from '../../../../modules/platform/index.ts';
import { runTk } from '../../../../modules/cli/lib/adapters/tk-client.ts';
import { board, check, grantPlanner, plan, request, tick, timers, token, withWorld } from './s5-fixture-b.ts';

const seen = [];
const unhandled: unknown[] = [];
const handle = (error: unknown) => { unhandled.push(error); };
process.on('unhandledRejection', handle);
try {
  await withWorld(async w => {
    const crash = new ProcessCrash('probe: dispatcher check crash');
    let injected = 0;
    const logs: string[] = [];
    const runtime = await board(w, timers(), {
      launcher: { startRun: async () => ({ handle: 'probe-pid' }), checkRun: async () => { injected++; throw crash; } },
      log: (line: string) => logs.push(line),
    });
    let rejected: unknown;
    try {
      await runtime.start();
      grantPlanner(w);
      runtime.wakeDispatcher();
      await tick();
      await tick();
    } catch (error) { rejected = error; }
    finally { try { await runtime.stop(); } catch (error) { rejected = error; await runtime.tkServer.close(); } }
    assert.equal(injected, 1, 'setup: dispatcher crash injected');
    console.log('board-plans logs:', JSON.stringify(logs));
    seen.push({ site: 'board-plans', escaped: rejected === crash || unhandled.includes(crash) });
  });

  await withWorld(async w => {
    const crash = new ProcessCrash('probe: store load crash');
    const runtime = await board(w);
    const load = w.plans.load.bind(w.plans);
    let injected = 0;
    try {
      grantPlanner(w);
      assert.equal((await request(runtime.tkServer.url, 'plan/load')).status, 200, 'setup: authenticated load');
      w.plans.load = () => { injected++; throw crash; };
      let answer;
      try { answer = await request(runtime.tkServer.url, 'plan/load'); }
      catch (error) { answer = { transportError: String(error) }; }
      console.log('tk-server load:', JSON.stringify(answer));
      assert.equal(injected, 1, 'setup: tk-server store crash injected');
      seen.push({ site: 'tk-server', escaped: unhandled.includes(crash) });
    } finally { w.plans.load = load; await runtime.stop(); }
  });

  await withWorld(async w => {
    const crash = new ProcessCrash('probe: client output crash');
    const runtime = await board(w);
    let first = true;
    let injected = false;
    let rejected;
    let exit;
    const printed = [];
    try {
      grantPlanner(w);
      try {
        exit = await runTk({ path: 'plan/load', method: 'GET', fields: { url: runtime.tkServer.url, planId: plan, token } }, {
          env: () => undefined,
          async print(text) {
            printed.push(JSON.parse(text));
            if (first) {
              first = false;
              assert.equal(printed[0].ok, true, 'setup: real HTTP round trip');
              injected = true;
              throw crash;
            }
          },
        });
      } catch (error) { rejected = error; }
      assert(injected, 'setup: client output crash injected');
      console.log('tk-client exit and output:', exit, JSON.stringify(printed.map(value => ({ ok: value.ok, error: value.error }))));
      seen.push({ site: 'tk-client', escaped: rejected === crash });
    } finally { await runtime.stop(); }
  });
} finally { process.off('unhandledRejection', handle); }
check('§1 original ProcessCrash escapes each site', seen,
  ['board-plans', 'tk-server', 'tk-client'].map(site => ({ site, escaped: true })));
