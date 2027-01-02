import type { BehavioralControl } from "../../testing/index.ts";

const PLAN_MOVES_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/plans/tests/plan-moves.test.ts",
];

const controls: readonly BehavioralControl[] = [
  {
    command: PLAN_MOVES_CMD,
    expectFailure: "submit, force_submit, approve and hand_over each refused with an open blocker",
    file: "modules/plans/lib/plan-moves.ts",
    name: "plans/allow-approve-with-blocker",
    next: '  if (false && action.kind === "approve" && hasOpenBlocker(state, action.rev)) {\n    return refused("cannot approve a revision with an open blocker");\n  }',
    old: '  if (action.kind === "approve" && hasOpenBlocker(state, action.rev)) {\n    return refused("cannot approve a revision with an open blocker");\n  }',
  },
  {
    command: PLAN_MOVES_CMD,
    expectFailure: "refuses submit with no revision, an open question, a rejected revision or a non-router actor",
    file: "modules/plans/lib/plan-moves.ts",
    name: "plans/allow-submit-open-question",
    next: '  if (false && hasOpenQuestion(state)) {\n    return refused("an open question blocks submit");\n  }',
    old: '  if (hasOpenQuestion(state)) {\n    return refused("an open question blocks submit");\n  }',
  },
  {
    command: PLAN_MOVES_CMD,
    expectFailure: "rejects stale owner approval and rejection revisions and refuses a router approval",
    file: "modules/plans/lib/plan-moves.ts",
    name: "plans/skip-stale-approval-check",
    next: '  if (false && action.rev !== state.plan.currentRev) {\n    return { kind: "stale", version: state.plan.currentRev };\n  }',
    old: '  if (action.rev !== state.plan.currentRev) {\n    return { kind: "stale", version: state.plan.currentRev };\n  }',
  },
  {
    command: PLAN_MOVES_CMD,
    expectFailure: null,
    file: "modules/plans/lib/plan-moves.ts",
    name: "plans/positive-closed-guard",
    next: '  if (state.plan.status === "skipped" || state.plan.status === "closed") {',
    old: '  if (state.plan.status === "closed" || state.plan.status === "skipped") {',
  },
];

export { controls };
