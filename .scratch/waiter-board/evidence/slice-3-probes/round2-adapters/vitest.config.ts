import { defineConfig } from "vitest/config";
import { shared } from "../../../../../vitest.config.ts";

export default defineConfig({
  ...shared,
  test: {
    ...shared.test,
    exclude: [],
    include: [".scratch/waiter-board/evidence/slice-3-probes/round2-adapters/*.test.ts"],
  },
});
