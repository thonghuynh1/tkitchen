const NO_TOOLS: readonly string[] = [];
const READ_ONLY_TOOLS = ["read", "bash", "grep", "find", "ls"] as const;
const EDITING_TOOLS = ["read", "bash", "grep", "find", "ls", "edit", "write"] as const;

const PLAN_LOOP = {
  blockedChecks: 3,
  chatBudgetTokens: 60_000,
  chatEntryTokens: 8000,
  chatPageTokens: 8000,
  chatPingLineTokens: 4000,
  chatPushTokens: 20_000,
  chatSummaryTokens: 8000,
  failuresToPause: 3,
  gates: {
    ownerApprove: true,
    questions: true,
    verify: true,
  },
  noteAfterMs: 1_800_000,
  resumeCapTokens: 200_000,
  roles: {
    implementer: { guide: "implementer", tools: EDITING_TOOLS },
    judge: { guide: "judge", tools: NO_TOOLS },
    planner: { guide: "planner", tools: EDITING_TOOLS },
    reviewer: { guide: "reviewer", tools: READ_ONLY_TOOLS },
    verifier: { guide: "verifier", tools: READ_ONLY_TOOLS },
  },
  stopAfterMs: 7_200_000,
  uploadCapBytes: 20_971_520,
  workerModelEnv: "TKITCHEN_WORKER_MODEL",
} as const;

export { PLAN_LOOP };
