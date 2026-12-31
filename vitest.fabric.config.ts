import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["modules/board-http/tests/fabric-theme-e2e.fabric.ts"],
    maxWorkers: 1,
  },
});
