import { expect, it, vi } from "vitest";
import { plansSeedsFromEnv, plansSimRootEmpty } from "./runner/plans-runner.ts";
import { runMoveSeed } from "./runner/plans-move-runner.ts";

const DEFAULT_SEEDS = 50;
const BREAK_SEED = 42;
const BREAK_AT_OP = 3;

function verifySweep(): void {
  const seeds = plansSeedsFromEnv(DEFAULT_SEEDS);
  const failures: string[] = [];
  for (const seed of seeds) {
    failures.push(...runMoveSeed(seed));
  }
  process.stdout.write(`plans-move DST: seeds=${String(seeds.length)} violations=${String(failures.length)}\n`);
  expect(failures.join("\n")).toBe("");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyRelaxedScopeIsCaught(): void {
  const relaxed = runMoveSeed(BREAK_SEED, {
    shapeToken: (input) => ({ planId: input.planId, token: input.token }),
  });
  expect(relaxed.join("\n")).toContain("INV-024");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyExceptionRemovesDirectory(): void {
  expect(() =>
    runMoveSeed(BREAK_SEED, {
      beforeOp: (opIndex) => {
        if (opIndex === BREAK_AT_OP) {
          throw new Error("injected operation failure");
        }
        return opIndex;
      },
    }),
  ).toThrow("injected operation failure");
  expect(plansSimRootEmpty()).toBe(true);
}

function verifyCloseFaultStillClosesAndRemoves(): void {
  expect(() =>
    runMoveSeed(BREAK_SEED, {
      afterRawClose: () => {
        throw new Error("injected close failure");
      },
    }),
  ).toThrow("injected close failure");
  expect(plansSimRootEmpty()).toBe(true);
}

vi.setConfig({ testTimeout: 300_000 });

it("plans-move DST holds INV-023, INV-024 and INV-026 on real SQLite", () => {
  expect.hasAssertions();
  verifySweep();
});

it("plans-move DST fails when the role and step guard is relaxed", () => {
  expect.hasAssertions();
  verifyRelaxedScopeIsCaught();
});

it("plans-move DST removes its seed directory when an operation throws", () => {
  expect.hasAssertions();
  verifyExceptionRemovesDirectory();
});

it("plans-move DST closes both connections and removes its directory when a close throws", () => {
  expect.hasAssertions();
  verifyCloseFaultStillClosesAndRemoves();
});
