import { defineConfig, mergeConfig } from "vitest/config";
import { env } from "node:process";
import { resolveMaxSlots } from "./scripts/resource-budget.ts";
import { shared } from "./vitest.config.ts";

const dstSkipFloors = env["DST_PROFILE"] === "smoke" || env["HEGEL_DEFAULT_PROFILE"] === "smoke";

export default mergeConfig(
  shared,
  defineConfig({
    test: {
      hookTimeout: 60_000,
      include: ["sim/**/*.sim.ts"],
      maxWorkers: resolveMaxSlots("sim"),
      provide: { dstSkipFloors },
      testTimeout: 300_000,
    },
  }),
);
