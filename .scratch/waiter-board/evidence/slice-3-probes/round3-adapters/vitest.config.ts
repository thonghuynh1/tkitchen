import { defineConfig } from "vitest/config";
import { shared } from "../../../../../vitest.config.ts";

export default defineConfig({
  ...shared,
  test: {
    ...shared.test,
    exclude: [],
    cache: false,
    include: [".scratch/waiter-board/evidence/slice-3-probes/round3-adapters/*.test.ts"],
  },
});
