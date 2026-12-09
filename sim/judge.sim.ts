import {
  runJudgeRestartTraceScenario,
  runJudgeFaultTraceScenario,
  runJudgeTraceScenario,
  writeJudgeTraceJsonl,
} from "./runner/judge-trace.ts";
import { describe, expect, it } from "vitest";
import {
  formatJudgeFailure,
  judgeSeedsFromEnv,
  judgeSimRootEmpty,
  runBrokenJudgeSeed,
  runJudgeSeed,
} from "./runner/judge-runner.ts";
import type { JudgeBrokenGuard } from "./runner/judge-runner.ts";
import { profileSeedCount } from "./runner/seed-profile.ts";

const FAST_SEEDS = 60;
const DEEP_SEEDS = 300;

describe("judge DST", () => {
  it("judge DST holds INV-010..015 and PRG-003 across crashes and busy posts", async () => {
    const traceOut = process.env["DST_TRACE_OUT"];
    if (traceOut !== undefined && traceOut.trim() !== "") {
      const path = traceOut.trim();
      const deadline = await runJudgeFaultTraceScenario("deadline");
      const failure = await runJudgeFaultTraceScenario("failure");
      const happy = await runJudgeTraceScenario();
      const restart = await runJudgeRestartTraceScenario();
      writeJudgeTraceJsonl(path, deadline);
      writeJudgeTraceJsonl(path + ".failure.jsonl", failure);
      writeJudgeTraceJsonl(path + ".happy.jsonl", happy);
      writeJudgeTraceJsonl(path + ".restart.jsonl", restart);
      const actions = [...deadline, ...failure, ...happy, ...restart].map((step) => step.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          "deadlinePasses",
          "judgeFails",
          "deadlineFires",
          "lateDecide",
          "lateSessionEnds",
          "outboxSuppresses",
          "ownerArchivesCard",
          "memberRetries0",
          "memberRetries1",
          "boardCrashes",
          "boardStarts",
          "routerCapReached",
        ]),
      );
      expect(judgeSimRootEmpty()).toBe(true);
      return;
    }
    const seeds = judgeSeedsFromEnv(profileSeedCount(FAST_SEEDS, DEEP_SEEDS));
    const failures: string[] = [];
    const crashPoints: Record<string, number> = {};
    const faults: Record<string, number> = {};
    let busyBursts = 0;
    let midSessionPings = 0;
    for (const seed of seeds) {
      const run = await runJudgeSeed(seed);
      for (const [fault, hits] of Object.entries(run.coverage.faults)) faults[fault] = (faults[fault] ?? 0) + hits;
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
        " faults=" +
        JSON.stringify(faults) +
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
      for (const fault of [
        "error",
        "no-decide",
        "deadline",
        "before-timer",
        "late-decide",
        "cap-retry",
        "archive-before",
        "archive-during",
        "archive-after",
        "readiness-retry",
        "graceful-stop",
      ]) {
        expect(faults[fault] ?? 0, "fault never hit: " + fault).toBeGreaterThan(0);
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
      { guard: "free-on-abort", invariant: "INV-011" },
      { guard: "ignore-deadline", invariant: "INV-015" },
      { guard: "apply-after-abort", invariant: "INV-015" },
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
