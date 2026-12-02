import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      ".scratch/**",
      ".verification-evidence/**",
      ".verification-skills/**",
      ".playwright-mcp/**",
    ],
  },
});
