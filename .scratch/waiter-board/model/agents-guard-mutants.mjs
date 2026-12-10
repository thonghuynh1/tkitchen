// Ticket 10 part 2 mutants.
const on = (m, name, patch) => ({ ...m, actions: { ...m.actions, [name]: { ...m.actions[name], ...patch } } });

export default [
  {
    label: "dispatcher starts runs on a paused card or host",
    expect: "INV-032",
    mutate: (m) => on(m, "startRun", { guard: (s) => s.run === "none" && s.starts < 5 }),
  },
  {
    label: "a setup failure at launch does not pause the host",
    expect: "INV-032",
    mutate: (m) => {
      const m1 = on(m, "launchRejected", { step: (s) => ({ ...s, starts: s.starts + 1, fails: s.fails + 3 }) });
      return m1;
    },
  },
  {
    label: "failures in a row never pause the card",
    expect: "INV-032",
    mutate: (m) => on(m, "failOther", { step: (s) => ({ ...s, run: "none", fails: s.fails + 1 }) }),
  },
  {
    label: "judge tool takes a card parameter and follows the injected card",
    expect: "INV-033",
    mutate: (m) => on(m, "injectedOtherCard", { step: (s) => ({ ...s, injected: true, wrongCard: true }) }),
  },
  {
    label: "gate accepts a tool call after the grant expired",
    expect: "INV-033",
    mutate: (m) => on(m, "callAfterExpiry", { step: (s) => ({ ...s, lateCalled: true, wrongCard: true }) }),
  },
  {
    label: "gate does not count tool reads against the chat budget",
    expect: "INV-034",
    mutate: (m) => on(m, "judgeRead", { guard: (s) => s.grantLive && s.used < 5, step: (s) => ({ ...s, used: s.used + 1, overBudget: s.used + 1 > 3 }) }),
  },
  {
    label: "no 2 h limit: a hung run is never ended",
    expect: "PRG-007",
    mutate: (m) => {
      let m1 = on(m, "finishClean", { guard: () => false });
      m1 = on(m1, "failOther", { guard: () => false });
      m1 = on(m1, "failSetup", { guard: () => false });
      return on(m1, "deadlineKill", { guard: () => false });
    },
  },
];
