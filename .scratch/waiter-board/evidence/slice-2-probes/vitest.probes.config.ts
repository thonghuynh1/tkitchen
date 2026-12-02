import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: [".scratch/waiter-board/evidence/slice-2-probes/*.probe.test.ts"] },
});
