// Ticket 10 part 1 mutants: each relaxes one guard and must break its rule.
const on = (m, name, patch) => ({ ...m, actions: { ...m.actions, [name]: { ...m.actions[name], ...patch } } });

export default [
  {
    label: "force_submit is accepted while a blocker is open",
    expect: "INV-029",
    mutate: (m) => on(m, "forceSubmitRefused", { step: (s) => ({ ...s, status: "pending_approval" }) }),
  },
  {
    label: "revise continues the stored session without checking the program",
    expect: "INV-030",
    mutate: (m) =>
      on(m, "judgeRevise", {
        step: (s) => {
          const resumed = !s.ctxBig;
          return { ...s, run: "planner", resumed, resumeBad: s.resumeBad || (resumed && s.storedExec !== s.executor) };
        },
      }),
  },
  {
    label: "revise continues the stored session past 200k tokens",
    expect: "INV-030",
    mutate: (m) =>
      on(m, "judgeRevise", {
        step: (s) => {
          const resumed = s.storedExec === s.executor;
          return { ...s, run: "planner", resumed, resumeBad: s.resumeBad || (resumed && s.ctxBig) };
        },
      }),
  },
  {
    label: "warnings count toward the blocked streak and escalate",
    expect: "INV-031",
    mutate: (m) => {
      const m1 = on(m, "verifyWarning", { step: (s) => ({ ...s, verified: true, blocker: false, warning: true, streak: s.streak + 1 }) });
      return on(m1, "escalate", { guard: (s) => s.status === "draft" && s.verified && s.streak >= 3 });
    },
  },
  {
    label: "no stop after 3 blocked checks: the judge keeps revising",
    expect: "PRG-006",
    mutate: (m) => {
      const m1 = on(m, "judgeRevise", { guard: (s) => s.status === "draft" && s.verified && s.blocker && s.run === "none" && s.rev < 6 });
      return on(m1, "escalate", { guard: () => false });
    },
  },
];
