import type { BehavioralControl } from "../../testing/index.ts";

const ROUTER_UNIT_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/router/tests/plan-router.test.ts",
];
const ROUTER_HELD_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/router/tests/plan-router-held.test.ts",
];

const controls: readonly BehavioralControl[] = [
  {
    command: ROUTER_UNIT_CMD,
    expectFailure: "wakes judge on failed and concern runs without posting notes (PRG-005)",
    file: "modules/router/lib/routing.ts",
    name: "router/skip-judge-on-concern",
    next: '  if (meta.outcome === "failed") {\n    return true;\n  }',
    old: '  if (meta.outcome === "failed" || meta.outcome === "concern") {\n    return true;\n  }',
  },
  {
    command: ROUTER_UNIT_CMD,
    expectFailure: "wakes judge on not_ready validation and planner open question (PRG-005)",
    file: "modules/router/lib/routing.ts",
    name: "router/skip-judge-on-not-ready",
    next: '  if (meta.role === "verifier") {\n    return false;\n  }',
    old: '  if (meta.role === "verifier") {\n    return hasNotReadyValidation(state);\n  }',
  },
  {
    command: ROUTER_HELD_CMD,
    expectFailure: "runs no mechanical transition on a held card until it is released",
    file: "modules/router/lib/mechanical.ts",
    name: "router/advance-held-card",
    next: "    if (state === null) {\n      return false;\n    }",
    old: "    if (state === null || this.deps.isHeld(state.plan.cardId)) {\n      return false;\n    }",
  },
  {
    command: ROUTER_UNIT_CMD,
    expectFailure: null,
    file: "modules/router/lib/routing.ts",
    name: "router/positive-concern-order",
    next: '  if (meta.outcome === "concern" || meta.outcome === "failed") {\n    return true;\n  }',
    old: '  if (meta.outcome === "failed" || meta.outcome === "concern") {\n    return true;\n  }',
  },
];

export { controls };
