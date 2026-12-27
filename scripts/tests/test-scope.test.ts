import { expect, it } from "vitest";
import {
  lastGreenBaseRef,
  readFullPassStamp,
  readSimChangedStamp,
  readSimStamp,
  readTestChangedStamp,
  readTestStamp,
  resolveScopeFiles,
  writeFullPassStamp,
  writeSimChangedStamp,
  writeSimStamp,
  writeTestChangedStamp,
  writeTestStamp,
} from "../sim-stamp.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { parseScopeArgs, planDirectScope, shouldRecordStamp } from "../test-scope.ts";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const SHORT_SHA_START = 0;
const SHORT_SHA_LEN = 7;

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

function gitCommit(dir: string, file: string, content: string): string {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  spawnSync("git", ["add", file], { cwd: dir });
  spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", file], {
    cwd: dir,
  });
  return spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
}

function setupLastGreenRepo(dir: string): string {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  gitCommit(dir, ".gitignore", "node_modules/\n");
  const greenSha = gitCommit(dir, "modules/plans/lib/a.ts", "export const a = 1;\n");
  writeTestChangedStamp(dir, greenSha);
  gitCommit(dir, "modules/plans/lib/a.ts", "export const a = 2;\n");
  gitCommit(dir, "docs/README.md", "# updated\n");
  return greenSha;
}

it("scopes against last-green-sha across multiple commits instead of HEAD~1", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "tk-last-green-"));
  try {
    const greenSha = setupLastGreenRepo(dir);
    const scoped = resolveScopeFiles(dir, "", "unit");
    expect(lastGreenBaseRef(dir, "unit")).toBe(greenSha);
    expect(scoped.baseLabel).toBe(`last-green:${greenSha.slice(SHORT_SHA_START, SHORT_SHA_LEN)}`);
    expect(scoped.files.map((entry) => entry.path)).toContain("modules/plans/lib/a.ts");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
