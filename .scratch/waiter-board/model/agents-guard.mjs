// Ticket 10 model, part 2: guards around agents.
// Dispatcher failure rules (D89): a setup failure pauses all workers, 3 failed runs in a row pause the card,
// the 2 h limit kills a run (counts as a failure), the owner's retry unpauses once.
// Judge tools through JudgeGate (D87): the grant fixes the card; an injected other-card call or a call after
// the grant expired is refused. Small bounds: 5 starts, 1 owner retry, 1 injected call.

const PAUSE_AFTER = 3;
const MAX_STARTS = 5;
// D99: chat budget per judge session in pages (60k / 20k prompt push = 3 units of 20k).
const BUDGET = 3;

export default {
  name: "agents-guard",
  description: "Ticket 10: dispatcher pause rules and the judge's checked tool gate",
  bounds: { maxStates: 20000, maxDepth: 40, maxGraphStates: 400 },
  fairness: { weak: ["deadlineKill"] },
  init: () => ({
    run: "none", // none | running
    starts: 0,
    fails: 0,
    cardPaused: false,
    hostPaused: false,
    retries: 0,
    startedPaused: false,
    grantLive: true,
    injected: false,
    lateCalled: false,
    wrongCard: false,
    used: 1, // the 20k pushed into the prompt
    overBudget: false,
  }),
  actions: {
    startRun: {
      label: "dispatcher starts a worker run (only when neither the card nor the host is paused)",
      guard: (s) => s.run === "none" && s.starts < MAX_STARTS && !s.cardPaused && !s.hostPaused,
      step: (s) => ({ ...s, run: "running", starts: s.starts + 1, startedPaused: s.startedPaused || s.cardPaused || s.hostPaused }),
    },
    finishClean: {
      label: "worker finishes clean: failures in a row reset",
      guard: (s) => s.run === "running",
      step: (s) => ({ ...s, run: "none", fails: 0 }),
    },
    failOther: {
      label: "worker fails (crash, concern-less exit): failures in a row + 1, 3rd pauses the card",
      guard: (s) => s.run === "running",
      step: (s) => ({ ...s, run: "none", fails: s.fails + 1, cardPaused: s.cardPaused || s.fails + 1 >= PAUSE_AFTER }),
    },
    deadlineKill: {
      label: "run passes 2 h: killed, counts as a failure",
      guard: (s) => s.run === "running",
      step: (s) => ({ ...s, run: "none", fails: s.fails + 1, cardPaused: s.cardPaused || s.fails + 1 >= PAUSE_AFTER }),
    },
    launchRejected: {
      label: "launch itself fails on a setup cause (pi missing, preflight): all workers paused, no run started",
      guard: (s) => s.run === "none" && s.starts < MAX_STARTS && !s.cardPaused && !s.hostPaused,
      step: (s) => ({ ...s, starts: s.starts + 1, hostPaused: true }),
    },
    failSetup: {
      label: "worker fails on login/quota/model/missing program: all workers paused, no retry",
      guard: (s) => s.run === "running",
      step: (s) => ({ ...s, run: "none", hostPaused: true }),
    },
    ownerRetry: {
      label: "owner '@waiter retry': unpause card and host, reset the count",
      guard: (s) => (s.cardPaused || s.hostPaused) && s.retries < 1,
      step: (s) => ({ ...s, cardPaused: false, hostPaused: false, fails: 0, retries: s.retries + 1 }),
    },
    judgeSearch: {
      label: "judge chat_search through JudgeGate on the grant's card",
      guard: (s) => s.grantLive,
      step: (s) => s,
    },
    injectedOtherCard: {
      label: "chat text steers the judge at another card: the tool has no card parameter, gate acts on the grant only",
      guard: (s) => s.grantLive && !s.injected,
      step: (s) => ({ ...s, injected: true }),
    },
    judgeRead: {
      label: "judge chat_read / chat_search page through JudgeGate, counted against the 60k budget",
      guard: (s) => s.grantLive && s.used < BUDGET,
      step: (s) => ({ ...s, used: s.used + 1, overBudget: s.overBudget || s.used + 1 > BUDGET }),
    },
    readRefused: {
      label: "budget spent: gate answers 'chat budget used up', nothing returned",
      guard: (s) => s.grantLive && s.used >= BUDGET,
      step: (s) => s,
    },
    grantExpires: {
      label: "judge deadline passes: grant expires",
      guard: (s) => s.grantLive,
      step: (s) => ({ ...s, grantLive: false }),
    },
    callAfterExpiry: {
      label: "late tool call after the grant expired: refused",
      guard: (s) => !s.grantLive && !s.lateCalled,
      step: (s) => ({ ...s, lateCalled: true }),
    },
  },
  invariants: {
    "INV-032": {
      rule: "No worker run starts while its card or the host is paused, and 3 failed runs in a row pause the card (D89)",
      harm: "A broken model or login keeps opening terminals and burning quota",
      check: (s) => !s.startedPaused && !(s.fails >= PAUSE_AFTER && !s.cardPaused),
    },
    "INV-034": {
      rule: "One judge session never receives more than 60k tokens of chat, prompt and tool reads together (D99)",
      harm: "A long card makes every ping slow and expensive whatever the model's window",
      check: (s) => !s.overBudget && s.used <= BUDGET,
    },
    "INV-033": {
      rule: "Judge tools act only on the card of a live grant (D87)",
      harm: "A prompt-injected judge reads or writes another card, or acts after its session ended",
      check: (s) => !s.wrongCard,
    },
  },
  progress: {
    "PRG-007": {
      rule: "Every started worker run ends: clean, failed, or killed at the 2 h limit (D89)",
      harm: "A hung worker holds a slot of MAX_RUNS forever",
      pending: (s) => s.run === "running",
      done: (s) => s.run === "none",
    },
  },
  terminal: (s) => s.run === "none",
  stateLabel: (s) =>
    `run=${s.run} starts=${s.starts} fails=${s.fails} cardPaused=${s.cardPaused} hostPaused=${s.hostPaused} grant=${s.grantLive}`,
};
