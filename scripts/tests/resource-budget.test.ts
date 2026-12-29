import { expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { planSlotBudget, withHeavyRunLock } from "../resource-budget.ts";
import path from "node:path";
import { removeTempDir } from "../temp-dir.ts";
import { tmpdir } from "node:os";

const GIB = 1_073_741_824;
const ONE = 1;
const TWO = 2;
const FOUR = 4;
const FIVE = 5;
const SIX = 6;
const SIXTEEN = 16;
const DEAD_PID = 999_999_999;
const RETRY_MS = 10;
const SHORT_WAIT_MS = 200;

it("throttles slot count down to 1 when free RAM drops near reserve", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const slots = planSlotBudget({
    cpuCount: SIXTEEN,
    freeMemoryBytes: FIVE * GIB,
    mode: "unit",
  });
  expect(slots).toBe(ONE);
});

it("scales slots up to mode caps when free RAM is plentiful", { timeout: 5000 }, () => {
  expect.hasAssertions();

  expect(planSlotBudget({ cpuCount: SIXTEEN, freeMemoryBytes: SIXTEEN * GIB, mode: "unit" })).toBe(SIX);
  expect(planSlotBudget({ cpuCount: SIXTEEN, freeMemoryBytes: SIXTEEN * GIB, mode: "sim" })).toBe(FOUR);
  expect(planSlotBudget({ cpuCount: SIXTEEN, freeMemoryBytes: SIXTEEN * GIB, mode: "coverage" })).toBe(FOUR);
  expect(planSlotBudget({ cpuCount: SIXTEEN, freeMemoryBytes: SIXTEEN * GIB, mode: "sim-io" })).toBe(TWO);
});

it("honors explicit requestedSlots overrides", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const slots = planSlotBudget({
    cpuCount: SIXTEEN,
    freeMemoryBytes: TWO * GIB,
    mode: "unit",
    requestedSlots: TWO,
  });
  expect(slots).toBe(TWO);
});

it("acquires, reclaims stale locks, and releases the heavy run lock", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const dir = mkdtempSync(path.join(tmpdir(), "heavy-lock-"));
  const lockPath = path.join(dir, "test.lock");
  try {
    writeFileSync(
      lockPath,
      JSON.stringify({ cwd: dir, label: "dead-job", pid: DEAD_PID, startedAt: Date.now() }),
      "utf8",
    );
    const outcome = withHeavyRunLock("live-job", () => "ok", {
      lockPath,
      maxWaitMs: SHORT_WAIT_MS,
      retryIntervalMs: RETRY_MS,
    });
    expect(outcome).toBe("ok");
  } finally {
    removeTempDir(dir);
  }
});
