import { defineConfig, mergeConfig } from "vitest/config";
import { shared } from "./vitest.config.ts";

export default mergeConfig(
  shared,
  defineConfig({
    test: {
      include: ["sim/**/*.sim.ts"],
      testTimeout: 300000,
      hookTimeout: 60000,
    },
  }),
);
