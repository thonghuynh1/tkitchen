// Whole-map check: slice 1 (model.mjs), ticket 02 (mailbox.mjs), ticket 03 (judge.mjs) and ticket 08
// (plans.mjs: its draft part, then its run part) run in turn.
// They share no state: each part starts once the part before it is terminal and sealed (a terminal part
// is replaced by SEALED, so the next part is not explored once per earlier terminal state). This keeps
// the product small; it exists so one --ledger run covers every INV/PRG the ledger promises. The coupling the
// judge needs (pings arriving during a session, crashes) lives inside judge.mjs, whose arrivals stand
// for mailbox deliveries (INV-007: delivered only after kitchen.db has the Trigger).
// Trace conformance keeps using each part on its own.
import slice1 from "./model.mjs";
import mailbox from "./mailbox.mjs";
import judge from "./judge.mjs";
import { planning, running } from "./plans.mjs";
import plansMove from "./plans-move.mjs";
import agentsPlan from "./agents-plan.mjs";
import agentsGuard from "./agents-guard.mjs";
import boardPlanUi from "./board-plan-ui.mjs";

// Parts that promise the same id (ticket 08's two plan parts) must all hold it.
function allOf(lifted) {
  const out = {};
  for (const checks of lifted)
    for (const [id, c] of Object.entries(checks)) {
      const prev = out[id];
      out[id] = prev === undefined ? c : { ...c, check: (s) => prev.check(s) && c.check(s) };
    }
  return out;
}

export function sequence(parts) {
  const keys = Object.keys(parts);
  const SEALED = "SEALED";
  const lift = (actions, key) =>
    Object.fromEntries(
      Object.entries(actions).map(([name, act]) => [
        key + "." + name,
        {
          ...act,
          guard: (s) => s[key] !== SEALED && act.guard(s[key]),
          step: (s) => ({ ...s, [key]: act.step(s[key]) }),
        },
      ]),
    );
  const liftChecks = (checks, key) =>
    Object.fromEntries(
      Object.entries(checks ?? {}).map(([id, c]) => [id, { ...c, check: (s) => s[key] === SEALED || c.check(s[key]) }]),
    );
  const liftProgress = (progress, key) =>
    Object.fromEntries(
      Object.entries(progress ?? {}).map(([id, p]) => [
        id,
        // a sealed part owes nothing (not pending) but proves nothing either (not done)
        { ...p, pending: (s) => s[key] !== SEALED && p.pending(s[key]), done: (s) => s[key] !== SEALED && p.done(s[key]) },
      ]),
    );
  const sealedBefore = (i) => (s) => keys.slice(0, i).every((k) => s[k] === SEALED);
  const before = sealedBefore;
  const seals = Object.fromEntries(
    keys.slice(0, -1).map((k, i) => [
      "seal." + k,
      {
        label: "part " + k + " is terminal; the next part starts",
        // a part with a pending progress promise is not handed over: sealing it would hide the promise
        guard: (s) =>
          sealedBefore(i)(s) &&
          s[k] !== SEALED &&
          parts[k].terminal(s[k]) &&
          Object.values(parts[k].progress ?? {}).every((g) => !g.pending(s[k])),
        step: (s) => ({ ...s, [k]: SEALED }),
      },
    ]),
  );
  const after = (actions, ready) =>
    Object.fromEntries(Object.entries(actions).map(([n, act]) => [n, { ...act, guard: (s) => ready(s) && act.guard(s) }]));
  return {
    name: "waiter-board-map",
    description: "Slice 1 board model, then the ticket 02 mailbox, the ticket 03 judge, and the ticket 08 plan store (planning, then running a handed-over plan), each once the one before is terminal",
    bounds: { maxStates: 800000, maxDepth: 60, maxGraphStates: 200 },
    init: () => Object.fromEntries(keys.map((k) => [k, parts[k].init()])),
    actions: Object.assign({}, seals, ...keys.map((k, i) => after(lift(parts[k].actions, k), before(i)))),
    invariants: allOf(keys.map((k) => liftChecks(parts[k].invariants, k))),
    progress: Object.assign({}, ...keys.map((k) => liftProgress(parts[k].progress, k))),
    terminal: (s) => keys.every((k) => s[k] === SEALED || parts[k].terminal(s[k])),
    stateLabel: (s) => keys.map((k) => (s[k] === SEALED ? k + "=done" : parts[k].stateLabel(s[k]))).join(" | "),
  };
}

export const parts = { board: slice1, mailbox, judge, plans: planning, planRun: running, plansMove, agentsPlan, agentsGuard, boardPlanUi };

export default sequence(parts);
