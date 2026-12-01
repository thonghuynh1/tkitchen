// Whole-map check: slice 1 (model.mjs) and ticket 02 (mailbox.mjs) run side by side.
// They share no state, so ticket 02 runs after slice 1 reaches its terminal state (the board as
// delivered); this keeps the product small; it exists so one --ledger run covers every
// INV/PRG the ledger promises. Trace conformance keeps using each part on its own.
import slice1 from "./model.mjs";
import mailbox from "./mailbox.mjs";

export function compose(a, b) {
  const lift = (actions, key) =>
    Object.fromEntries(
      Object.entries(actions).map(([name, act]) => [
        key + "." + name,
        { ...act, guard: (s) => act.guard(s[key]), step: (s) => ({ ...s, [key]: act.step(s[key]) }) },
      ]),
    );
  const liftChecks = (checks, key) =>
    Object.fromEntries(Object.entries(checks ?? {}).map(([id, c]) => [id, { ...c, check: (s) => c.check(s[key]) }]));
  const liftProgress = (progress, key) =>
    Object.fromEntries(
      Object.entries(progress ?? {}).map(([id, p]) => [
        id,
        { ...p, pending: (s) => p.pending(s[key]), done: (s) => p.done(s[key]) },
      ]),
    );
  const after = (actions, ready) =>
    Object.fromEntries(Object.entries(actions).map(([n, act]) => [n, { ...act, guard: (s) => ready(s) && act.guard(s) }]));
  return {
    name: "waiter-board-map",
    description: "Slice 1 board model, then the ticket 02 mailbox model once the board is terminal (independent state)",
    bounds: { maxStates: 400000, maxDepth: 40, maxGraphStates: 200 },
    init: () => ({ board: a.init(), mailbox: b.init() }),
    actions: { ...lift(a.actions, "board"), ...after(lift(b.actions, "mailbox"), (s) => a.terminal(s.board)) },
    invariants: { ...liftChecks(a.invariants, "board"), ...liftChecks(b.invariants, "mailbox") },
    progress: { ...liftProgress(a.progress, "board"), ...liftProgress(b.progress, "mailbox") },
    terminal: (s) => a.terminal(s.board) && b.terminal(s.mailbox),
    stateLabel: (s) => a.stateLabel(s.board) + " | " + b.stateLabel(s.mailbox),
  };
}

export default compose(slice1, mailbox);
