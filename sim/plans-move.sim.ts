import { expect, it, vi } from "vitest";
import { plansSeedsFromEnv, plansSimRootEmpty } from "./runner/plans-runner.ts";
import { runMoveSeed } from "./runner/plans-move-runner.ts";

const DEFAULT_SEEDS = 50;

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

vi.setConfig({ testTimeout: 300_000 });

it("plans-move DST holds INV-023, INV-024 and INV-026 on real SQLite", () => {
  expect.hasAssertions();
  verifySweep();
});
