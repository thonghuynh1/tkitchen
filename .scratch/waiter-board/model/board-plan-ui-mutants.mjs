// Ticket 11 mutants: each relaxes one guard and must break its invariant/progress rule.
const on = (m, name, patch) => ({ ...m, actions: { ...m.actions, [name]: { ...m.actions[name], ...patch } } });

export default [
  {
    label: "agent/router is allowed to approve without 422 HumanRequired",
    expect: "INV-035",
    mutate: (m) => on(m, "agentApproveRefused", { step: (s) => ({ ...s, status: "approved", badRoleAction: true }) }),
  },
  {
    label: "viewer is allowed to mutate plan or call @waiter",
    expect: "INV-035",
    mutate: (m) => on(m, "viewerActionRefused", { step: (s) => ({ ...s, badRoleAction: true }) }),
  },
  {
    label: "stale Approve on uiRev != rev approves the unread newer revision",
    expect: "INV-036",
    mutate: (m) =>
      on(m, "staleApproveRefused", { step: (s) => ({ ...s, status: "approved", badStaleApprove: true }) }),
  },
  {
    label: "Reject with empty comment succeeds",
    expect: "INV-036",
    mutate: (m) => on(m, "rejectEmptyRefused", { step: (s) => ({ ...s, status: "draft", badEmptyReject: true }) }),
  },
  {
    label: "verifier runs automatically while open questions remain or before Verify Plan click",
    expect: "INV-037",
    mutate: (m) =>
      on(m, "humanRequestsVerify", {
        guard: (s) => s.status === "draft" && !s.verifying,
        step: (s) => ({ ...s, verifying: true, badPrematureVerify: s.openQuestions > 0 }),
      }),
  },
  {
    label: "out-of-order HTTP GET rolls back uiPlanVersion",
    expect: "INV-038",
    mutate: (m) =>
      on(m, "staleResponseIgnored", { step: (s) => ({ ...s, uiPlanVersion: s.uiPlanVersion - 1, badVersionRollback: true }) }),
  },
  {
    label: "verifyClean forgets to submit to pending_approval so plan stalls",
    expect: "PRG-008",
    mutate: (m) => on(m, "verifyClean", { step: (s) => ({ ...s, verifying: false }) }),
  },
];
