import { expect, it } from "vitest";
import { planChangedTests } from "../test-changed.ts";

it("ignores deleted or renamed docs, scratch, and evidence files", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const plan = planChangedTests([
    { path: ".scratch/kitchen-modules/overview.md", status: "D" },
    { path: ".verification-evidence/run/output.ts", status: "D" },
    { path: "docs/old.md", status: "R100" },
  ]);
  expect(plan).toStrictEqual({ files: [], kind: "none", reasons: [] });
});

it("selects related tests for modified source files", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const plan = planChangedTests([
    { path: "modules/router/lib/routing.ts", status: "M" },
    { path: "README.md", status: "M" },
  ]);
  expect(plan).toStrictEqual({ files: ["modules/router/lib/routing.ts"], kind: "related", reasons: [] });
});

it("escalates on deleted code files, config files, and testing primitives", { timeout: 1000 }, () => {
  expect.hasAssertions();

  expect(planChangedTests([{ path: "modules/router/lib/old.ts", status: "D" }]).kind).toBe("full");
  expect(planChangedTests([{ path: "vitest.config.ts", status: "M" }]).kind).toBe("full");
  expect(planChangedTests([{ path: "modules/testing/lib/contract.ts", status: "M" }]).kind).toBe("full");
});
