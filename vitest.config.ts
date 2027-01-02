import { argv, env } from "node:process";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import { createDstTraceReporter } from "./scripts/dst-trace-reporter.ts";
import { resolveMaxSlots } from "./scripts/resource-budget.ts";

function concurrencyMode(): "coverage" | "unit" {
  if (argv.includes("--coverage")) {
    return "coverage";
  }
  return "unit";
}

const traceOutput = env["DST_TRACE_OUT"] ?? "";
const statsOutput = env["DST_STATS_OUT"] ?? "";

const shared = defineConfig({
  test: {
    coverage: {
      exclude: ["**/tests/**", "**/*.test.*", "modules/testing/**"],
      include: ["modules/**/lib/**/*.ts", "src/**/*.{ts,tsx}"],
      provider: "v8",
    },
    exclude: [
      ...configDefaults.exclude,
      "lint/canary/**",
      ".scratch/**",
      ".verification-evidence/**",
      ".verification-skills/**",
      ".playwright-mcp/**",
    ],
    maxWorkers: resolveMaxSlots(concurrencyMode()),
    provide: { dstTracing: traceOutput !== "" },
    reporters: ["default", createDstTraceReporter({ statsOutput, traceOutput })],
  },
});

const LINT_TESTS = "lint/tests/**/*.test.js";
const BROWSER_TESTS = "modules/board-http/tests/web-e2e.test.ts";

export { shared };
export default mergeConfig(
  shared,
  defineConfig({
    test: {
      projects: [
        { extends: true, test: { exclude: [LINT_TESTS, BROWSER_TESTS], name: "app", sequence: { groupOrder: 1 } } },
        {
          extends: true,
          test: { include: [BROWSER_TESTS], maxWorkers: 1, name: "browser", sequence: { groupOrder: 2 } },
        },
        {
          extends: true,
          test: { include: [LINT_TESTS], isolate: false, maxWorkers: 1, name: "lint", sequence: { groupOrder: 0 } },
        },
      ],
    },
  }),
);
