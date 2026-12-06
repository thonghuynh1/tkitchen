import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [".scratch/waiter-board/evidence/slice-3-probes/round2-router/*.probe.test.ts"],
    exclude: configDefaults.exclude,
    testTimeout: 10_000,
  },
});
