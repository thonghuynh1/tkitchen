// Ticket 09 mutants: each removes one guard and must break its expected invariant or progress rule.

const on = (m, name, patch) => ({ ...m, actions: { ...m.actions, [name]: { ...m.actions[name], ...patch } } });

export default [
  {
    label: "dispatcher starts a second run without checking MAX_RUNS",
    expect: "INV-023",
    mutate: (m) =>
      on(m, "dispatcherStart", {
        guard: (s) => s.up && (s.workStatus === "requested" || s.workStatus === "starting") && s.runId < 2,
      }),
  },
  {
    label: "internal tk API accepts a revoked RUN_TOKEN",
    expect: "INV-024",
    mutate: (m) =>
      on(m, "staleTokenAttempt", {
        step: (s) => ({ ...s, badTokenAccepted: true }),
      }),
  },
  {
    label: "internal tk API skips route planId === token plan_id check",
    expect: "INV-024",
    mutate: (m) =>
      on(m, "crossPlanAttempt", {
        step: (s) => ({ ...s, crossPlanAccepted: true }),
      }),
  },
  {
    label: "outbox replay inserts a duplicate work row on restart without idempotency check",
    expect: "INV-025",
    mutate: (m) =>
      on(m, "replayOutbox", {
        guard: (s) => s.up && (s.outbox === "pending" || s.outbox === "done") && s.workCount < 2,
        step: (s) => ({ ...m.actions.replayOutbox.step(s), workCount: s.workCount + 1 }),
      }),
  },
  {
    label: "dispatcher follow marks killed run failed without releasing step hold",
    expect: "INV-026",
    mutate: (m) =>
      on(m, "dispatcherFollowKill", {
        step: (s) => ({ ...m.actions.dispatcherFollowKill.step(s), stepHeld: s.stepHeld }),
      }),
  },
  {
    label: "router wakes a judge session on mechanical verify-ready submit",
    expect: "INV-027",
    mutate: (m) =>
      on(m, "routerHandleTrigger", {
        step: (s) => {
          const next = m.actions.routerHandleTrigger.step(s);
          if (s.triggerOutcome === "clean" && s.workRole === "verifier") {
            return { ...next, mechanicalWokeJudge: true };
          }
          return next;
        },
      }),
  },
  {
    label: "board startup forgets to fail pre-crash running workers (zombies stuck on old port forever)",
    expect: "PRG-005",
    mutate: (m) =>
      on(m, "boardStarts", {
        step: (s) => ({ ...s, up: true, hostPort: s.hostPort + 1 }),
      }),
  },
  {
    label: "router wakes the judge on a failed verifier run but queues no replacement",
    expect: "INV-028",
    mutate: (m) =>
      on(m, "routerHandleTrigger", {
        step: (s) => {
          const next = m.actions.routerHandleTrigger.step(s);
          if (s.triggerOutcome === "failed" && s.workRole === "verifier") {
            return { ...next, workStatus: s.workStatus, runStatus: s.runStatus };
          }
          return next;
        },
      }),
  },
];
