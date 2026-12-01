import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { root: "C:/Hackathon/tkitchen", include: [".scratch/waiter-board/evidence/slice-1-probes/*.probe.test.ts"], testTimeout: 60_000 },
});
