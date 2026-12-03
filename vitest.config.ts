import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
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
  },
});
