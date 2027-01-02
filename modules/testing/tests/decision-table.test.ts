import { expect, it } from "vitest";
import { defineDecisionTable } from "../index.ts";

type TransitionKey =
  | "closed:complete"
  | "closed:describe"
  | "closed:reopen"
  | "open:complete"
  | "open:describe"
  | "open:reopen";

interface TransitionDecision {
  readonly nextStatus: "closed" | "open";
  readonly outcome: "allow" | "reject_already_closed" | "reject_already_open";
}

const KEYS: readonly TransitionKey[] = [
  "open:complete",
  "open:reopen",
  "open:describe",
  "closed:complete",
  "closed:reopen",
  "closed:describe",
];

const TASK_TRANSITIONS = defineDecisionTable<TransitionKey, TransitionDecision>(KEYS, {
  "closed:complete": { nextStatus: "closed", outcome: "reject_already_closed" },
  "closed:describe": { nextStatus: "closed", outcome: "allow" },
  "closed:reopen": { nextStatus: "closed", outcome: "reject_already_closed" },
  "open:complete": { nextStatus: "closed", outcome: "allow" },
  "open:describe": { nextStatus: "open", outcome: "allow" },
  "open:reopen": { nextStatus: "open", outcome: "reject_already_open" },
});

it("drives exhaustive policy lookup and flags uncovered table cells", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const observed = new Set(TASK_TRANSITIONS.entries().map((row) => row.key));
  const closedNextStatuses = TASK_TRANSITIONS.entries()
    .filter((row) => row.key.startsWith("closed:"))
    .map((row) => TASK_TRANSITIONS.lookup(row.key).nextStatus);
  expect(closedNextStatuses).toStrictEqual(["closed", "closed", "closed"]);
  expect(TASK_TRANSITIONS.keys()).toStrictEqual(KEYS);
  expect(TASK_TRANSITIONS.missingCoverage(observed)).toStrictEqual([]);
  expect(TASK_TRANSITIONS.missingCoverage(new Set<TransitionKey>(["open:complete"]))).toContain("closed:reopen");
});
