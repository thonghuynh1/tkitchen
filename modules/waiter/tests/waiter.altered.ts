import type { BehavioralControl } from "../../testing/index.ts";

const WAITER_UNIT_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/waiter/tests/deliverer.test.ts",
];

const controls: readonly BehavioralControl[] = [
  {
    command: WAITER_UNIT_CMD,
    expectFailure: [
      "gives up after 5 tries only when the kitchen lacks the ping",
      "crash after kitchen write then long lock is delivered (INV-009 counterexample)",
    ],
    file: "modules/waiter/lib/deliverer.ts",
    name: "waiter/mark-failed-when-kitchen-has",
    next: "          try {\n            kitchenHas = false && this.inbox.hasTrigger(waiterPingId(letter.cardId, letter.entryId));\n          }",
    old: "          try {\n            kitchenHas = this.inbox.hasTrigger(waiterPingId(letter.cardId, letter.entryId));\n          }",
  },
  {
    command: WAITER_UNIT_CMD,
    expectFailure: "retries after a kitchen failure with backoff and then delivers",
    file: "modules/waiter/lib/deliverer.ts",
    name: "waiter/skip-backoff-delay",
    next: "        const delay = 0;",
    old: "        const delay = this.backoffMs[index] ?? 0;",
  },
  {
    command: WAITER_UNIT_CMD,
    expectFailure: "retries after a kitchen failure with backoff and then delivers",
    file: "modules/waiter/lib/deliverer.ts",
    name: "waiter/fail-on-first-try",
    next: "        if (attempts >= 1) {",
    old: "        if (attempts >= this.maxTries) {",
  },
  {
    command: WAITER_UNIT_CMD,
    expectFailure: null,
    file: "modules/waiter/lib/deliverer.ts",
    name: "waiter/positive-delay-floor",
    next: "    const delay = Math.max(0, dueMs - this.clock.now().getTime() + 0);",
    old: "    const delay = Math.max(0, dueMs - this.clock.now().getTime());",
  },
];

export { controls };
