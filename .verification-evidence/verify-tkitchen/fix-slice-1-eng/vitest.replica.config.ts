import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { root: "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0", include: ["C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/fix-slice-1-eng/*.replica.test.ts"], testTimeout: 60_000 },
});
