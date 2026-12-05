import { describe, expect, it } from "vitest";
import { formatPlansFailure, plansSeedsFromEnv, plansSimRootEmpty, runPlansSeed } from "./runner/plans-runner.ts";

describe("plans DST", () => {
  it("holds INV-016..022 and PRG-004 across crashes on real SQLite", () => {
    const seeds = plansSeedsFromEnv(300);
    const failures: string[] = [];
    const crashPoints: Record<string, number> = {};
    for (const seed of seeds) {
      const run = runPlansSeed(seed);
      for (const [point, hits] of Object.entries(run.coverage.crashPoints)) {
        crashPoints[point] = (crashPoints[point] ?? 0) + hits;
      }
      if (run.violations.length > 0) {
        failures.push(formatPlansFailure(run));
      }
    }
    process.stdout.write(
      `plans DST: seeds=${String(seeds.length)} violations=${String(failures.length)} crashPoints=${JSON.stringify(
        crashPoints,
      )}\n`,
    );
    expect(failures.join("\n")).toBe("");
    if (seeds.length >= 30) {
      for (const point of ["after-begin", "before-commit", "after-commit"]) {
        expect(crashPoints[point] ?? 0, `crash point ${point} never hit`).toBeGreaterThan(0);
      }
    }
    expect(plansSimRootEmpty()).toBe(true);
  });
});
