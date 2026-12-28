// Ticket 11 model: board runs a plan (3-role permissions + Layer 3 422 HumanRequired,
// explicit Verify Plan gate with blocker-fix carry-forward, stale-rev & mandatory Reject comment,
// monotonic planVersion SSE sync and demotion cut-off).

const MAX_REVS = 3;

export default {
  name: "board-plan-ui",
  description: "Ticket 11: 3-role permissions, 422 HumanRequired, explicit Verify Plan gate, Reject comment, stale-rev race, monotonic planVersion",
  bounds: { maxStates: 40000, maxDepth: 40, maxGraphStates: 400 },
  fairness: { weak: ["verifyClean", "plannerFixBlocker", "humanApprove", "humanHandOver", "sseSync"] },
  init: () => ({
    status: "draft", // draft | pending_approval | approved | handed_over
    rev: 1,
    planVersion: 1,
    uiRev: 1,
    uiPlanVersion: 1,
    openQuestions: 1, // 0 or 1
    verifyRequested: false,
    verifying: false,
    blocker: false,
    memberRole: "editor", // invited member role: editor | viewer (owner is always present)
    roleChanged: false,
    badRoleAction: false,
    badStaleApprove: false,
    badEmptyReject: false,
    badPrematureVerify: false,
    badVersionRollback: false,
    rejectedOnce: false,
    fixedBlockerOnce: false,
    askedFollowupOnce: false,
  }),
  actions: {
    editorAnswersQuestion: {
      label: "owner/editor answers Q1 (via Plan pane or Chat) -> single truth in kitchen.db",
      guard: (s) => s.status === "draft" && s.openQuestions > 0,
      step: (s) => ({ ...s, openQuestions: 0, planVersion: s.planVersion + 1 }),
    },
    viewerActionRefused: {
      label: "viewer tries to answer Q1, call @waiter, or approve: refused (403)",
      guard: (s) => s.memberRole === "viewer",
      step: (s) => s,
    },
    agentApproveRefused: {
      label: "agent/router tries to approve or hand over: refused at core (422 HumanRequired)",
      guard: (s) => s.status === "pending_approval" || s.status === "approved",
      step: (s) => s,
    },
    ownerDemotesToViewer: {
      label: "owner changes member role from editor -> viewer in Members dropdown",
      guard: (s) => s.memberRole === "editor" && !s.roleChanged && s.status !== "handed_over",
      step: (s) => ({ ...s, memberRole: "viewer", roleChanged: true, planVersion: s.planVersion + 1 }),
    },
    humanRequestsVerify: {
      label: "owner/editor clicks Verify Plan once all open questions are settled (D114)",
      guard: (s) => s.status === "draft" && s.openQuestions === 0 && !s.verifyRequested && !s.verifying,
      step: (s) => ({ ...s, verifyRequested: true, verifying: true, planVersion: s.planVersion + 1 }),
    },
    verifyClean: {
      label: "fresh verifier passes clean -> router auto-submits to pending_approval",
      guard: (s) => s.status === "draft" && s.verifying,
      step: (s) => ({
        ...s,
        verifying: false,
        blocker: false,
        status: "pending_approval",
        planVersion: s.planVersion + 1,
      }),
    },
    verifyBlocker: {
      label: "fresh verifier finds blocker -> planner auto-revises to fix it first",
      guard: (s) => s.status === "draft" && s.verifying && !s.fixedBlockerOnce && s.rev < MAX_REVS,
      step: (s) => ({ ...s, verifying: false, blocker: true, planVersion: s.planVersion + 1 }),
    },
    plannerFixBlocker: {
      label: "planner resolves blocker -> saves rev+1 carrying verifyRequested forward",
      guard: (s) => s.status === "draft" && s.blocker && s.verifyRequested && s.rev < MAX_REVS,
      step: (s) => ({
        ...s,
        rev: s.rev + 1,
        blocker: false,
        verifying: true,
        fixedBlockerOnce: true,
        planVersion: s.planVersion + 1,
      }),
    },
    plannerAsksFollowup: {
      label: "planner needs human input during blocker fix -> opens Q and pauses verify",
      guard: (s) => s.status === "draft" && s.blocker && s.openQuestions === 0 && !s.askedFollowupOnce,
      step: (s) => ({
        ...s,
        openQuestions: 1,
        blocker: false,
        verifyRequested: false,
        verifying: false,
        askedFollowupOnce: true,
        planVersion: s.planVersion + 1,
      }),
    },
    sseSync: {
      label: "plan_updated SSE updates open modal monotonically to latest rev and planVersion",
      guard: (s) => s.uiPlanVersion < s.planVersion,
      step: (s) => ({ ...s, uiRev: s.rev, uiPlanVersion: s.planVersion }),
    },
    staleResponseIgnored: {
      label: "out-of-order HTTP GET with older planVersion is ignored by modal",
      guard: (s) => s.uiPlanVersion > 1,
      step: (s) => s,
    },
    humanApprove: {
      label: "owner/editor clicks Approve on matching rev (with no open blocker)",
      guard: (s) => s.status === "pending_approval" && s.uiRev === s.rev && !s.blocker,
      step: (s) => ({ ...s, status: "approved", planVersion: s.planVersion + 1 }),
    },
    staleApproveRefused: {
      label: "in-flight Approve with stale uiRev != rev is refused (409 stale) and refreshes UI",
      guard: (s) => s.status === "pending_approval" && s.uiRev !== s.rev,
      step: (s) => ({ ...s, uiRev: s.rev, uiPlanVersion: s.planVersion }),
    },
    rejectEmptyRefused: {
      label: "Reject with empty comment is refused (comment mandatory per D108)",
      guard: (s) => s.status === "pending_approval",
      step: (s) => s,
    },
    humanRejectWithComment: {
      label: "owner/editor clicks Reject with comment -> back to draft for planner revision",
      guard: (s) =>
        s.status === "pending_approval" &&
        s.uiRev === s.rev &&
        !s.rejectedOnce &&
        s.rev < MAX_REVS,
      step: (s) => ({
        ...s,
        status: "draft",
        rev: s.rev + 1,
        verifyRequested: false,
        verifying: false,
        rejectedOnce: true,
        planVersion: s.planVersion + 1,
      }),
    },
    humanHandOver: {
      label: "owner/editor clicks Hand over on approved matching rev",
      guard: (s) => s.status === "approved" && s.uiRev === s.rev && !s.blocker,
      step: (s) => ({ ...s, status: "handed_over", planVersion: s.planVersion + 1 }),
    },
  },
  invariants: {
    "INV-035": {
      rule: "Only human owner or editor mutates plan lifecycle or triggers @waiter; viewer and agents are refused (403 / 422 HumanRequired) (D107)",
      harm: "A viewer or RUN_TOKEN agent self-approves a plan or triggers paid waiter runs",
      check: (s) => !s.badRoleAction,
    },
    "INV-036": {
      rule: "Approve/Reject/Hand over with a stale rev or empty Reject comment changes nothing (D108)",
      harm: "An unread revision is approved during a race, or a rejection leaves the planner with no reason",
      check: (s) => !s.badStaleApprove && !s.badEmptyReject,
    },
    "INV-037": {
      rule: "Fresh verifier never runs on a draft until owner/editor clicks Verify Plan with zero open questions (D114)",
      harm: "Heavy verifier workers fire mid-grill before decisions are settled",
      check: (s) => !s.badPrematureVerify && !(s.verifying && (!s.verifyRequested || s.openQuestions > 0)),
    },
    "INV-038": {
      rule: "Modal planVersion never rolls back on out-of-order fetches (D111)",
      harm: "An older GET overwrites a newer rev in the open modal",
      check: (s) => !s.badVersionRollback && s.uiPlanVersion <= s.planVersion,
    },
  },
  progress: {
    "PRG-008": {
      rule: "Once Verify Plan is clicked on a settled draft, the plan can still reach handed_over (or reopen a question for the human) (D108, D114)",
      harm: "A verified or rejected plan gets stuck in draft or pending_approval",
      pending: (s) => s.verifyRequested && s.status !== "handed_over" && s.openQuestions === 0,
      done: (s) => s.status === "handed_over" || s.openQuestions > 0,
    },
  },
  terminal: (s) => s.status === "handed_over" && s.uiPlanVersion === s.planVersion,
  stateLabel: (s) =>
    `st=${s.status} rev=${s.rev}/${s.uiRev} pv=${s.planVersion}/${s.uiPlanVersion} q=${s.openQuestions} vr=${s.verifyRequested} v=${s.verifying} blk=${s.blocker} role=${s.memberRole}`,
};
