import { describe, expect, it } from "vitest";
import {
  formatJudgeFailure,
  judgeSeedsFromEnv,
  judgeSimRootEmpty,
  runBrokenJudgeSeed,
  runJudgeSeed,
  runJudgeTraceScenario,
  writeJudgeTraceJsonl,
} from "./runner/judge-runner.ts";
import type { JudgeBrokenGuard } from "./runner/judge-runner.ts";

describe("judge DST", () => {
  it("judge DST holds INV-010..014 and PRG-003 across crashes and busy posts", async () => {
    const traceOut = process.env["DST_TRACE_OUT"];
    if (traceOut !== undefined && traceOut.trim() !== "") {
      const trace = await runJudgeTraceScenario();
      writeJudgeTraceJsonl(traceOut.trim(), trace);
      expect(trace.length).toBeGreaterThan(5);
      expect(judgeSimRootEmpty()).toBe(true);
      return;
    }
    const seeds = judgeSeedsFromEnv(300);
    const failures: string[] = [];
    const crashPoints: Record<string, number> = {};
    let busyBursts = 0;
    let midSessionPings = 0;
    for (const seed of seeds) {
      const run = await runJudgeSeed(seed);
      busyBursts += run.coverage.busyBursts;
      midSessionPings += run.coverage.midSessionPings;
      for (const [point, n] of Object.entries(run.coverage.crashPoints)) {
        crashPoints[point] = (crashPoints[point] ?? 0) + n;
      }
      if (run.violations.length > 0) failures.push(formatJudgeFailure(run));
    }
    process.stdout.write(
      "judge DST: seeds=" +
        String(seeds.length) +
        " violations=" +
        String(failures.length) +
        " crashPoints=" +
        JSON.stringify(crashPoints) +
        " busyBursts=" +
        String(busyBursts) +
        " midSessionPings=" +
        String(midSessionPings) +
        "\n",
    );
    expect(failures.join("\n")).toBe("");
    if (seeds.length >= 30) {
      for (const point of [
        "after-hold",
        "after-session-start",
        "after-judgment-commit",
        "after-reply-post",
        "before-mark-posted",
      ]) {
        expect(crashPoints[point] ?? 0, "crash point " + point + " never hit").toBeGreaterThan(0);
      }
      expect(busyBursts).toBeGreaterThan(0);
      expect(midSessionPings).toBeGreaterThan(0);
    }
    expect(judgeSimRootEmpty()).toBe(true);
  });

  it("harness catches broken judge guards", async () => {
    const guards: { guard: JudgeBrokenGuard; invariant: string }[] = [
      { guard: "no-hold", invariant: "INV-011" },
      { guard: "delete-judged", invariant: "INV-010" },
      { guard: "fresh-ids", invariant: "INV-012" },
      { guard: "append-entry", invariant: "INV-013" },
      { guard: "replied-at-commit", invariant: "INV-014" },
      { guard: "keep-judging", invariant: "PRG-003" },
    ];
    for (const { guard, invariant } of guards) {
      const run = await runBrokenJudgeSeed(1, guard);
      const caught = run.violations.some((violation) => violation.invariantId === invariant);
      expect(caught, "broken guard " + guard + " was not caught by " + invariant + ": " + formatJudgeFailure(run)).toBe(
        true,
      );
    }
    expect(judgeSimRootEmpty()).toBe(true);
  });
});
