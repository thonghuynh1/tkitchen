import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import { createDstTraceReporter } from "./scripts/dst-trace-reporter.ts";
import { env } from "node:process";

const traceOutput = env["DST_TRACE_OUT"] ?? "";

const shared = defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["modules/**/lib/**/*.ts", "src/**/*.{ts,tsx}"],
      exclude: ["**/tests/**", "**/*.test.*", "modules/testing/**"],
    },
    exclude: [
      ...configDefaults.exclude,
      "lint/canary/**",
      ".scratch/**",
      ".verification-evidence/**",
      ".verification-skills/**",
      ".playwright-mcp/**",
    ],
    maxWorkers: 4,
    provide: { dstTracing: traceOutput !== "" },
    reporters: ["default", createDstTraceReporter(traceOutput)],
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
