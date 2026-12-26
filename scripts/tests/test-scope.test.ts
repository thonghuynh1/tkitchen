import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { parseScopeArgs, planDirectScope, shouldRecordStamp } from "../test-scope.ts";
import {
  readFullPassStamp,
  readSimChangedStamp,
  readSimStamp,
  readTestChangedStamp,
  readTestStamp,
  writeFullPassStamp,
  writeSimChangedStamp,
  writeSimStamp,
  writeTestChangedStamp,
  writeTestStamp,
} from "../sim-stamp.ts";
import path from "node:path";
import { tmpdir } from "node:os";

function createSampleRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tk-scope-"));
  mkdirSync(path.join(dir, "modules/plans/lib"), { recursive: true });
  mkdirSync(path.join(dir, "modules/plans/tests"), { recursive: true });
  mkdirSync(path.join(dir, "sim"), { recursive: true });
  mkdirSync(path.join(dir, "scripts/tests"), { recursive: true });
  writeFileSync(path.join(dir, "modules/plans/tests/plans.test.ts"), "");
  writeFileSync(path.join(dir, "sim/plans.sim.ts"), 'import "../modules/plans/index.ts";');
  writeFileSync(path.join(dir, "scripts/tests/dst.test.ts"), "");
  return dir;
}

function readAllStamps(dir: string): readonly (string | null)[] {
  return [
    readFullPassStamp(dir),
    readSimStamp(dir),
    readSimChangedStamp(dir),
    readTestStamp(dir),
    readTestChangedStamp(dir),
  ];
}

function writeAllStamps(dir: string, sha: string): void {
  writeFullPassStamp(dir, sha);
  writeSimStamp(dir, sha);
  writeSimChangedStamp(dir, sha);
  writeTestStamp(dir, sha);
  writeTestChangedStamp(dir, sha);
}

it("selects only direct module tests and matching sim files", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const dir = createSampleRepo();
  try {
    expect(planDirectScope(dir, [{ path: "modules/plans/lib/move.ts", status: "M" }], "unit").files).toStrictEqual([
      "modules/plans/tests/plans.test.ts",
    ]);
    expect(planDirectScope(dir, [{ path: "modules/plans/lib/move.ts", status: "M" }], "sim").files).toStrictEqual([
      "sim/plans.sim.ts",
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("parses scope CLI arguments and detects filtered passthrough args", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(parseScopeArgs(["--sim", "--base", "HEAD~1", "--dry-run", "--", "--maxWorkers=2"])).toStrictEqual({
    baseRef: "HEAD~1",
    dryRun: true,
    forceFull: false,
    kind: "sim",
    passthrough: ["--maxWorkers=2"],
  });
  expect(shouldRecordStamp(["--coverage", "--maxWorkers=2"])).toBe(true);
  expect(shouldRecordStamp(["--coverage", "-t", "only one"])).toBe(false);
});

it("roundtrips full, sim, and test SHA stamps in a temporary directory", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "tk-stamps-"));
  const sha = "0123456789abcdef0123456789abcdef01234567";
  try {
    expect(readAllStamps(dir)).toStrictEqual([null, null, null, null, null]);
    writeAllStamps(dir, sha);
    expect(readAllStamps(dir)).toStrictEqual([sha, sha, sha, sha, sha]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
