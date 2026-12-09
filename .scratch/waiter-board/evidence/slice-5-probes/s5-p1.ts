import assert from 'node:assert/strict';
import { DRAFT, PLAN, grant, snapshot, tk, withTk } from '../../../../modules/board-http/tests/tk-fixture.ts';
import { nextActions } from '../../../../modules/plans/index.ts';
import { parseCommand } from '../../../../modules/cli/index.ts';
import { runTk } from '../../../../modules/cli/lib/adapters/tk-client.ts';
import { ok, privateTmp, token } from './s5-fixture-a.ts';

const failures: string[] = [];
await privateTmp(async () => {
  console.log('CLI alias plan validate:', JSON.stringify(parseCommand(['plan', 'validate', '--rev', '1'])));
  console.log('CLI malformed --rev:', JSON.stringify(parseCommand(['step', 'validate', '--rev', 'oops'])));
  for (const verdict of ['ready', 'not_ready']) {
    for (const mode of ['stale', 'missing', 'string', 'fractional', 'current', 'cli-missing']) {
      await withTk(async world => {
        const planner = token(), verifier = token();
        grant(world, { role: 'planner', stepKey: null, tag: '000001', token: planner });
        grant(world, { role: 'verifier', stepKey: null, tag: '000002', token: verifier });
        await ok(world, { route: 'plan/save', token: planner, body: { baseRev: 0, draft: DRAFT } });
        const read = await ok(world, { method: 'GET', route: 'plan/load', token: verifier });
        assert.deepEqual((read.plan as { currentRev: number }).currentRev, 1);
        await ok(world, { route: 'plan/save', token: planner, body: { baseRev: 1, draft: { ...DRAFT, body: 'Revision 2' } } });
        assert.equal(world.store.load(PLAN)?.currentRev, 2);
        const before = snapshot(world), wakes = world.wakes.length;
        let accepted: boolean, rejected: boolean, info: unknown;
        if (mode === 'cli-missing') {
          const parsed = parseCommand(['step', 'validate', '--verdict', verdict]);
          if (parsed.ok && parsed.command.kind === 'tk') {
            let printed = '';
            const env: Record<string, string> = { TK_URL: world.server.url, TK_RUN_TOKEN: verifier, TK_PLAN_ID: PLAN };
            const code = await runTk(parsed.command.request, { env: name => env[name], print: async text => { printed = text; } });
            accepted = code === 0;
            rejected = !accepted;
            info = { fields: parsed.command.request.fields, code, error: JSON.parse(printed).error };
          } else {
            accepted = false;
            rejected = true;
            info = parsed;
          }
        } else {
          const rev = { stale: 1, missing: undefined, string: '1', fractional: 1.5, current: 2 }[mode];
          const result = await tk(world, { route: 'step/validate', token: verifier, body: { verdict, ...(rev === undefined ? {} : { rev }) } });
          accepted = result.status === 200;
          rejected = result.status >= 400 && result.status < 500;
          if (mode === 'stale') assert.equal(result.body.error, 'stale', 'setup: stale control');
          info = { status: result.status, error: result.body.error };
        }
        const changed = before !== snapshot(world) || wakes !== world.wakes.length;
        const state = world.store.loadState(PLAN);
        assert(state);
        const recorded = state.validations.map(v => [v.rev, v.verdict]);
        const canAutoSubmit = nextActions(state).some(a => a.kind === 'submit' && a.takenBy === 'router');
        console.log(verdict, mode, JSON.stringify({ info, changed, recorded, canAutoSubmit }));
        if (mode === 'current') assert(accepted && changed, 'setup: current revision positive control');
        else if (!rejected || changed) failures.push(`${verdict}/${mode}`);
      });
    }
  }
});
assert.deepEqual(failures, [], 'D70: only a supplied, valid, current seen revision may be validated');
