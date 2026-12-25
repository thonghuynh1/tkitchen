import { describe, expect, it } from "vitest";
import {
  formatWaiterFailure,
  runBrokenWaiterSeed,
  runWaiterSeed,
  runWaiterTraceScenario,
  waiterSeedsFromEnv,
  waiterSimRootEmpty,
  writeWaiterTraceJsonl,
} from "./runner/waiter-runner.ts";
import type { WaiterBrokenGuard } from "./runner/waiter-runner.ts";
import { profileSeedCount } from "./runner/seed-profile.ts";

const FAST_SEEDS = 60;
const DEEP_SEEDS = 300;
const COVERAGE_FLOOR_SEEDS = 30;

function assertWaiterCoverageFloors(counts: {
  readonly crashInserted: number;
  readonly gaveUp: number;
  readonly retryDelivered: number;
  readonly seedCount: number;
}): void {
  if (counts.seedCount < COVERAGE_FLOOR_SEEDS) {
    return;
  }
  expect(counts.gaveUp).toBeGreaterThan(0);
  expect(counts.retryDelivered).toBeGreaterThan(0);
  expect(counts.crashInserted).toBeGreaterThan(0);
}

describe("waiter DST", () => {
  it("waiter DST holds INV-005..INV-009 and PRG-002 across crashes, lock bursts and retries", async () => {
    const traceOut = process.env["DST_TRACE_OUT"];
    if (traceOut !== undefined && traceOut.trim() !== "") {
      const parsedSeed = Number.parseInt(process.env["DST_SEED"] ?? "7", 10);
      const trace = await runWaiterTraceScenario(Number.isFinite(parsedSeed) ? parsedSeed : 7);
      writeWaiterTraceJsonl(traceOut.trim(), trace);
      expect(waiterSimRootEmpty()).toBe(true);
      return;
    }
    const seeds = waiterSeedsFromEnv(profileSeedCount(FAST_SEEDS, DEEP_SEEDS));
    const failures: string[] = [];
    let delivered = 0;
    let gaveUp = 0;
    let retryDelivered = 0;
    let crashInserted = 0;
    for (const seed of seeds) {
      const run = await runWaiterSeed(seed);
      if (run.delivered) delivered += 1;
      if (run.coverage.gaveUp) gaveUp += 1;
      if (run.coverage.retryDelivered) retryDelivered += 1;
      if (run.coverage.crashInserted) crashInserted += 1;
      if (run.violations.length > 0) failures.push(formatWaiterFailure(run));
    }
    process.stdout.write(
      "waiter DST: seeds=" +
        String(seeds.length) +
        " delivered=" +
        String(delivered) +
        " violations=" +
        String(failures.length) +
        " gaveUp=" +
        String(gaveUp) +
        " retryDelivered=" +
        String(retryDelivered) +
        " crashInserted=" +
        String(crashInserted) +
        "\n",
    );
    expect(failures.join("\n")).toBe("");
    expect(delivered).toBe(seeds.length);
    assertWaiterCoverageFloors({ crashInserted, gaveUp, retryDelivered, seedCount: seeds.length });
    expect(waiterSimRootEmpty()).toBe(true);
  });

  it("harness catches broken guards", async () => {
    const guards: WaiterBrokenGuard[] = [
      "random-id",
      "second-tx",
      "mark-first",
      "no-wake",
      "ignore-slip",
      "skip-giveup-check",
      "drop-failed-frame",
    ];
    for (const guard of guards) {
      let caught = false;
      for (let seed = 1; seed <= 20 && !caught; seed += 1) {
        const run = await runBrokenWaiterSeed(seed, guard);
        caught = run.violations.some(
          (violation) =>
            (guard !== "ignore-slip" || violation.invariantId === "INV-008") &&
            (guard !== "skip-giveup-check" || violation.invariantId === "INV-009") &&
            (guard !== "drop-failed-frame" || violation.invariantId === "D25"),
        );
      }
      expect(caught, "broken guard " + guard + " was not caught").toBe(true);
    }
    expect(waiterSimRootEmpty()).toBe(true);
  });
});
