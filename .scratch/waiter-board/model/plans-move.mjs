// Ticket 09 model: judge outbox -> plan_work -> dispatcher (follow/release/finish/start) ->
// worker CLI (/v1/tk/plans/:planId/... with SHA-256 RUN_TOKEN) -> "run-finished" Trigger -> PlanRouter.
// Small bounds: 1 card/plan (planA) + 1 cross-plan attempt (planB), MAX_RUNS = 1, 1 host crash budget,
// router replacement of a failed verifier run while runId < MAX_ATTEMPTS.

const MAX_RUNS = 1;
const MAX_CRASHES = 1;
// Router replaces a failed verifier run (D75) only while runId < MAX_ATTEMPTS. The code caps it with the step's release counter.
const MAX_ATTEMPTS = 3;

export default {
  name: "plans-move",
  description:
    "Ticket 09: judge work-move outbox replay, dispatcher round (follow/release/finish/start), token-gated tk CLI, crash recovery, and mechanical vs judge routing",
  bounds: { maxStates: 50000, maxDepth: 40, maxGraphStates: 200 },
  fairness: {
    weak: [
      "boardStarts",
      "replayOutbox",
      "dispatcherStart",
      "workerStart",
      "workerFinishClean",
      "dispatcherFollowKill",
      "dispatcherEmitTrigger",
      "routerHandleTrigger",
    ],
  },
  init: () => ({
    up: true,
    crashes: 0,
    hostPort: 1,
    // Judge outbox: none -> pending (committed in KitchenStore) -> done (replayed into SqlitePlanStore)
    outbox: "none",
    workCount: 0,
    // Current work item: none | requested | starting | running | done | failed
    workStatus: "none",
    // Role of current work item: none | planner | verifier
    workRole: "none",
    // Plan status: draft | verified_ready | pending_approval
    planStatus: "draft",
    // Active run tracking
    runId: 0,
    runPort: 0,
    runStatus: "none", // none | starting | running | finished_clean | finished_concern | failed
    activeRuns: 0,
    tokenActive: false,
    stepHeld: false,
    pidAlive: false,
    // Security / fault counters
    badTokenAccepted: false,
    crossPlanAccepted: false,
    duplicateTrigger: false,
    mechanicalWokeJudge: false,
    // Trigger & router
    triggerEmittedForRun: 0,
    triggerPending: false,
    triggerOutcome: "none", // none | clean | concern | failed
    judgeWoken: false,
    chatNotePosted: false,
  }),
  actions: {
    judgeDecidesPlan: {
      label: "judge commits [plan, reply] in KitchenStore outbox (pending)",
      guard: (s) => s.up && s.outbox === "none",
      step: (s) => ({ ...s, outbox: "pending" }),
    },
    replayOutbox: {
      label: "outbox replays judge plan move idempotently into plan_work (at most 1 row)",
      guard: (s) => s.up && s.outbox === "pending",
      step: (s) => ({
        ...s,
        outbox: "done",
        workCount: s.workCount === 0 ? 1 : s.workCount,
        workStatus: s.workStatus === "none" ? "requested" : s.workStatus,
        workRole: s.workRole === "none" ? "planner" : s.workRole,
      }),
    },
    dispatcherStart: {
      label: "dispatcher start: CAS requested -> starting, mint RUN_TOKEN, spawn pwsh+pi (respects MAX_RUNS)",
      guard: (s) => s.up && s.workStatus === "requested" && s.activeRuns < MAX_RUNS,
      step: (s) => ({
        ...s,
        workStatus: "starting",
        runId: s.runId + 1,
        runPort: s.hostPort,
        runStatus: "starting",
        activeRuns: s.activeRuns + 1,
        tokenActive: true,
        pidAlive: true,
      }),
    },
    workerStart: {
      label: "worker calls POST /v1/tk/plans/planA/work/start with active RUN_TOKEN on live ephemeral port",
      guard: (s) => s.up && s.runStatus === "starting" && s.tokenActive && s.pidAlive && s.runPort === s.hostPort,
      step: (s) => ({
        ...s,
        workStatus: "running",
        runStatus: "running",
        stepHeld: true,
      }),
    },
    workerFinishClean: {
      label: "worker saves rev/verdict and calls tk work finish (clean): revokes token, frees hold",
      guard: (s) => s.up && s.runStatus === "running" && s.tokenActive && s.pidAlive && s.runPort === s.hostPort,
      step: (s) => ({
        ...s,
        workStatus: "done",
        runStatus: "finished_clean",
        activeRuns: s.activeRuns - 1,
        tokenActive: false,
        stepHeld: false,
        planStatus: s.workRole === "verifier" ? "verified_ready" : s.planStatus,
      }),
    },
    workerFinishConcern: {
      label: "worker calls tk work finish --concern: revokes token, frees hold",
      guard: (s) =>
        s.up && s.runStatus === "running" && s.tokenActive && s.pidAlive && s.runPort === s.hostPort && s.workRole === "planner",
      step: (s) => ({
        ...s,
        workStatus: "done",
        runStatus: "finished_concern",
        activeRuns: s.activeRuns - 1,
        tokenActive: false,
        stepHeld: false,
      }),
    },
    terminalKilled: {
      label: "user or OS closes a current worker pwsh window before tk work finish",
      guard: (s) => s.up && (s.runStatus === "starting" || s.runStatus === "running") && s.pidAlive && s.runPort === s.hostPort,
      step: (s) => ({ ...s, pidAlive: false }),
    },
    dispatcherFollowKill: {
      label: "dispatcher follow+release sees PID gone: marks run failed, revokes token, frees hold",
      guard: (s) => s.up && (s.runStatus === "starting" || s.runStatus === "running") && !s.pidAlive,
      step: (s) => ({
        ...s,
        workStatus: "failed",
        runStatus: "failed",
        activeRuns: s.activeRuns - 1,
        tokenActive: false,
        stepHeld: false,
      }),
    },
    staleTokenAttempt: {
      label: "stale or revoked RUN_TOKEN calls /v1/tk/plans/planA/... -> rejected 401",
      guard: (s) => s.up && s.runId > 0 && !s.tokenActive && !s.badTokenAccepted,
      step: (s) => s,
    },
    crossPlanAttempt: {
      label: "active planA RUN_TOKEN calls /v1/tk/plans/planB/... -> rejected 403",
      guard: (s) => s.up && s.tokenActive && !s.crossPlanAccepted,
      step: (s) => s,
    },
    dispatcherEmitTrigger: {
      label: "dispatcher finish emits one idempotent run-finished:<runId> Trigger",
      guard: (s) =>
        s.up &&
        (s.runStatus === "finished_clean" || s.runStatus === "finished_concern" || s.runStatus === "failed") &&
        s.triggerEmittedForRun < s.runId,
      step: (s) => ({
        ...s,
        triggerEmittedForRun: s.runId,
        triggerPending: true,
        triggerOutcome:
          s.runStatus === "finished_clean" ? "clean" : s.runStatus === "finished_concern" ? "concern" : "failed",
      }),
    },
    routerHandleTrigger: {
      label: "PlanRouter runs advanceMechanical first, then wakes judge on concern/failure or posts 1-line note",
      guard: (s) => s.up && s.triggerPending,
      step: (s) => {
        if (s.triggerOutcome === "clean" && s.workRole === "planner") {
          return {
            ...s,
            triggerPending: false,
            triggerOutcome: "none",
            workStatus: "requested",
            workRole: "verifier",
            runStatus: "none",
            chatNotePosted: true,
          };
        }
        if (s.triggerOutcome === "clean" && s.workRole === "verifier" && s.planStatus === "verified_ready") {
          return {
            ...s,
            triggerPending: false,
            triggerOutcome: "none",
            planStatus: "pending_approval",
            chatNotePosted: true,
          };
        }
        if (s.triggerOutcome === "failed" && s.workRole === "verifier" && s.runId < MAX_ATTEMPTS) {
          // D75: the router still lists "verify" and no work is open, so it queues one replacement.
          return {
            ...s,
            triggerPending: false,
            triggerOutcome: "none",
            judgeWoken: true,
            workStatus: "requested",
            runStatus: "none",
          };
        }
        return {
          ...s,
          triggerPending: false,
          triggerOutcome: "none",
          judgeWoken: true,
        };
      },
    },
    hostCrash: {
      label: "tkitchen board process crashes",
      guard: (s) => s.up && s.crashes < MAX_CRASHES && s.outbox !== "none" && !isDone(s),
      step: (s) => ({ ...s, up: false, crashes: s.crashes + 1 }),
    },
    boardStarts: {
      label: "tkitchen board restarts on new ephemeral port: clean-slate sweep fails pre-crash runs, revokes tokens, frees holds",
      guard: (s) => !s.up,
      step: (s) => {
        const hadInFlight = s.runStatus === "starting" || s.runStatus === "running";
        return {
          ...s,
          up: true,
          hostPort: s.hostPort + 1,
          workStatus: hadInFlight ? "failed" : s.workStatus,
          runStatus: hadInFlight ? "failed" : s.runStatus,
          activeRuns: 0,
          tokenActive: false,
          stepHeld: false,
          pidAlive: false,
        };
      },
    },
  },
  invariants: {
    "INV-023": {
      rule: "Active runs never exceed MAX_RUNS and never go negative",
      harm: "Two terminals run the same work item or the host spawns past MAX_RUNS",
      check: (s) => s.activeRuns >= 0 && s.activeRuns <= MAX_RUNS,
    },
    "INV-024": {
      rule: "A revoked RUN_TOKEN or cross-plan route call is never accepted by /v1/tk/plans/:planId/...",
      harm: "A finished, crashed, or cross-plan worker mutates another plan or writes after its run ended",
      check: (s) => !s.badTokenAccepted && !s.crossPlanAccepted,
    },
    "INV-025": {
      rule: "A committed judge work move produces at most one open work row across crashes and outbox replays",
      harm: "Crashing between judge_session commit and plan_work replay duplicates or loses work",
      check: (s) => s.workCount <= 1,
    },
    "INV-026": {
      rule: "Every ended or failed run has its token revoked and its step hold released",
      harm: "A dead worker leaves a zombie hold that blocks the plan forever",
      check: (s) =>
        !(
          (s.runStatus === "finished_clean" || s.runStatus === "finished_concern" || s.runStatus === "failed") &&
          (s.tokenActive || s.stepHeld)
        ),
    },
    "INV-027": {
      rule: "Mechanical transitions never wake a judge session and run-finished:<runId> is emitted at most once",
      harm: "Mechanical steps waste judge calls or duplicate chat notes and triggers",
      check: (s) => !s.mechanicalWokeJudge && !s.duplicateTrigger,
    },
    "INV-028": {
      rule: "Once the router has handled a failed verifier run, the verify step has work requested again (D75)",
      harm: "A killed verifier leaves the plan with no worker; the card idles until someone notices",
      check: (s) =>
        !(
          s.up &&
          s.workRole === "verifier" &&
          s.workStatus === "failed" &&
          s.judgeWoken &&
          !s.triggerPending &&
          s.runId < MAX_ATTEMPTS &&
          s.triggerEmittedForRun === s.runId
        ),
    },
  },
  progress: {
    "PRG-005": {
      rule: "Every committed judge work request eventually reaches pending_approval or wakes the judge on concern/failure",
      harm: "A work item gets stuck in requested/starting/running or its finished result is silently dropped",
      pending: (s) => s.outbox !== "none" && !isDone(s),
      done: (s) => isDone(s),
    },
  },
  terminal: (s) => s.up && (s.outbox === "none" || isDone(s)),
  stateLabel: (s) =>
    `up=${s.up} port=${s.hostPort} outbox=${s.outbox} role=${s.workRole} work=${s.workStatus} run=${s.runStatus} plan=${s.planStatus} trig=${s.triggerPending} judge=${s.judgeWoken}`,
};

function isDone(s) {
  return s.up && !s.triggerPending && (s.planStatus === "pending_approval" || s.judgeWoken);
}
