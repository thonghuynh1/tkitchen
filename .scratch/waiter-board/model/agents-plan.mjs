// Ticket 10 model, part 1: the planning loop run by agents.
// Fresh verifier per revision with blocker/warning findings (D83, D84), planner Revise that continues a stored
// session only for the same program under 200k tokens (D82), hard block on submit, 3 blocked checks in a row
// -> "blocker needs you" escalation, the owner answers once in chat. Small bounds: 1 owner answer, 1 program change.

const BLOCKED_LIMIT = 3;
const OWNER_ANSWERS = 1;

const verifyGuard = (s) => s.status === "draft" && !s.verified && s.run === "none";

export default {
  name: "agents-plan",
  description: "Ticket 10: verify findings, hard block, revise with stored-session resume, blocked streak escalation",
  bounds: { maxStates: 20000, maxDepth: 60, maxGraphStates: 400 },
  fairness: { weak: ["verifyClean", "judgeRevise", "plannerSaveSmall", "submit", "escalate"] },
  init: () => ({
    status: "draft", // draft | escalated | pending_approval
    rev: 1,
    verified: false,
    blocker: false,
    warning: false,
    streak: 0,
    answers: 0,
    run: "none", // none | planner
    executor: "pi", // worker program set by the owner
    storedExec: "pi", // program of the stored planner session (rev 1's planner was pi)
    ctxBig: false, // stored session >= 200k tokens
    resumed: false,
    resumeBad: false,
    execChanged: false,
  }),
  actions: {
    verifyClean: {
      label: "fresh verifier: no findings -> ready",
      guard: verifyGuard,
      step: (s) => ({ ...s, verified: true, blocker: false, warning: false, streak: 0 }),
    },
    verifyWarning: {
      label: "fresh verifier: warnings only -> ready (warnings never block)",
      guard: verifyGuard,
      step: (s) => ({ ...s, verified: true, blocker: false, warning: true, streak: 0 }),
    },
    verifyBlocker: {
      label: "fresh verifier: an open blocker -> not_ready, blocked streak + 1",
      guard: verifyGuard,
      step: (s) => ({ ...s, verified: true, blocker: true, warning: false, streak: s.streak + 1 }),
    },
    submit: {
      label: "router submits a verified revision with no open blocker",
      guard: (s) => s.status === "draft" && s.verified && !s.blocker,
      step: (s) => ({ ...s, status: "pending_approval" }),
    },
    forceSubmitRefused: {
      label: "owner tries force_submit while a blocker is open: refused, nothing written",
      guard: (s) => s.status === "draft" && s.verified && s.blocker,
      step: (s) => s,
    },
    judgeRevise: {
      label: "judge revise: planner continues the stored session only if same program, stored, < 200k",
      guard: (s) => s.status === "draft" && s.verified && s.blocker && s.streak < BLOCKED_LIMIT && s.run === "none",
      step: (s) => {
        const resumed = s.storedExec === s.executor && !s.ctxBig;
        const bad = resumed && (s.storedExec !== s.executor || s.ctxBig);
        return { ...s, run: "planner", resumed, resumeBad: s.resumeBad || bad };
      },
    },
    plannerSaveSmall: {
      label: "planner saves the next revision; session stored under 200k",
      guard: (s) => s.run === "planner",
      step: (s) => ({ ...s, run: "none", rev: s.rev + 1, verified: false, blocker: false, storedExec: s.executor, ctxBig: false }),
    },
    plannerSaveBig: {
      label: "planner saves the next revision; session stored at or past 200k",
      guard: (s) => s.run === "planner",
      step: (s) => ({ ...s, run: "none", rev: s.rev + 1, verified: false, blocker: false, storedExec: s.executor, ctxBig: true }),
    },
    changeProgram: {
      label: "owner switches the worker program (pi -> claude)",
      guard: (s) => !s.execChanged && s.run === "none",
      step: (s) => ({ ...s, executor: "claude", execChanged: true }),
    },
    escalate: {
      label: "3rd blocked check in a row: judge escalates 'blocker needs you' (no submit)",
      guard: (s) => s.status === "draft" && s.verified && s.blocker && s.streak >= BLOCKED_LIMIT,
      step: (s) => ({ ...s, status: "escalated" }),
    },
    ownerAnswers: {
      label: "owner answers the escalation in chat: streak reset, revise follows",
      guard: (s) => s.status === "escalated" && s.answers < OWNER_ANSWERS,
      step: (s) => ({ ...s, status: "draft", streak: 0, answers: s.answers + 1 }),
    },
  },
  invariants: {
    "INV-029": {
      rule: "A revision with an open blocker is never submitted, forced or not (D83)",
      harm: "A plan with a known blocking problem reaches approval and implementation",
      check: (s) => !(s.status === "pending_approval" && s.blocker),
    },
    "INV-030": {
      rule: "A planner Revise continues a stored session only for the same program and under 200k tokens (D82)",
      harm: "A Claude run is fed a Pi session, or a bloated session keeps growing",
      check: (s) => !s.resumeBad,
    },
    "INV-031": {
      rule: "'Blocker needs you' is raised only while the current revision has an open blocker; warnings never escalate (D83, D84)",
      harm: "Warnings stall the plan or wake the owner for nothing",
      check: (s) => !(s.status === "escalated" && !s.blocker),
    },
  },
  progress: {
    "PRG-006": {
      rule: "A revision with an open blocker eventually leads to a clean submit or a 'blocker needs you' escalation (D83)",
      harm: "Planner and verifier ping-pong forever, or a blocked plan sits with nobody told",
      pending: (s) => s.status === "draft" && s.verified && s.blocker,
      done: (s) => s.status === "pending_approval" || s.status === "escalated",
    },
  },
  terminal: (s) => s.status === "pending_approval" || (s.status === "escalated" && s.answers >= OWNER_ANSWERS),
  stateLabel: (s) =>
    `status=${s.status} rev=${s.rev} verified=${s.verified} blocker=${s.blocker} warn=${s.warning} streak=${s.streak} run=${s.run} exec=${s.executor}/${s.storedExec} big=${s.ctxBig} resumed=${s.resumed}`,
};
