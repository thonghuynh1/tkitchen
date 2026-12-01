export default [
  {
    label: "retry makes a fresh Trigger id (plain INSERT, no fixed id)",
    expect: "INV-005",
    mutate: (m) => ({
      ...m,
      actions: {
        ...m.actions,
        deliverInsert: { ...m.actions.deliverInsert, step: (s) => ({ ...s, triggerRows: s.triggerRows + 1, inserted: true }) },
      },
    }),
  },
  {
    label: "chat entry and mailbox letter saved in two transactions",
    expect: "INV-006",
    mutate: (m) => ({
      ...m,
      actions: {
        ...m.actions,
        memberPostsWaiter: { ...m.actions.memberPostsWaiter, step: (s) => ({ ...s, entry: "saved" }) },
        enqueueLetter: {
          label: "second transaction: write the mailbox letter",
          guard: (s) => s.boardUp && s.entry === "saved" && s.letter === "none",
          step: (s) => ({ ...s, letter: "pending", awake: true }),
        },
      },
    }),
  },
  {
    label: "letter marked delivered before the kitchen write",
    expect: "INV-007",
    mutate: (m) => ({
      ...m,
      actions: {
        ...m.actions,
        deliverInsert: {
          ...m.actions.deliverInsert,
          step: (s) => ({ ...s, letter: "delivered", inserted: true }),
        },
        deliverMark: {
          ...m.actions.deliverMark,
          step: (s) => ({ ...s, triggerRows: s.triggerRows === 0 ? 1 : s.triggerRows, inserted: false, awake: false }),
        },
      },
    }),
  },
  {
    label: "server ignores the Order slip: a resent POST saves a second entry",
    expect: "INV-008",
    mutate: (m) => ({
      ...m,
      actions: {
        ...m.actions,
        browserResendsPost: {
          ...m.actions.browserResendsPost,
          step: (s) => ({ ...s, resends: s.resends + 1, entries: s.entries + 1 }),
        },
      },
    }),
  },
  {
    label: "board start does not wake the deliverer",
    expect: "PRG-002",
    mutate: (m) => ({
      ...m,
      actions: { ...m.actions, boardStarts: { ...m.actions.boardStarts, step: (s) => ({ ...s, boardUp: true }) } },
    }),
  },
  {
    label: "deliverer gives up without reading kitchen.db first",
    expect: "INV-009",
    mutate: (m) => ({
      ...m,
      actions: {
        ...m.actions,
        deliverFails: {
          ...m.actions.deliverFails,
          step: (s) =>
            s.attempts + 1 >= 2
              ? { ...s, attempts: s.attempts + 1, letter: "failed", awake: false }
              : { ...s, attempts: s.attempts + 1, awake: true },
        },
      },
    }),
  },
];
