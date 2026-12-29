import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { parsePassedVitestFiles, recordPassedTestFiles } from "../test-cache-runner.ts";
import { collectRepoSnapshot } from "../check-cache.ts";
import path from "node:path";
import { planTestFileCache } from "../test-cache.ts";
import { removeTempDir } from "../temp-dir.ts";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const ONE = 1;
const TWO = 2;

function gitCommit(dir: string, file: string, content: string): void {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  spawnSync("git", ["add", file], { cwd: dir });
  spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", file], {
    cwd: dir,
  });
}

function setupModularRepo(dir: string): readonly string[] {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  gitCommit(dir, "package.json", '{"name":"demo"}\n');
  gitCommit(dir, "app/modules/alpha/index.ts", "export const alpha = 1;\n");
  gitCommit(
    dir,
    "app/modules/alpha/tests/alpha.test.ts",
    'import { alpha } from "../index.ts";\nexport const x = alpha;\n',
  );
  gitCommit(
    dir,
    "app/modules/beta/index.ts",
    'import { alpha } from "../alpha/index.ts";\nexport const beta = alpha + 1;\n',
  );
  gitCommit(
    dir,
    "app/modules/beta/tests/beta.test.ts",
    'import { beta } from "../index.ts";\nexport const y = beta;\n',
  );
  gitCommit(dir, "app/modules/gamma/index.ts", "export const gamma = 3;\n");
  gitCommit(
    dir,
    "app/modules/gamma/tests/gamma.test.ts",
    'import { gamma } from "../index.ts";\nexport const z = gamma;\n',
  );
  return [
    "app/modules/alpha/tests/alpha.test.ts",
    "app/modules/beta/tests/beta.test.ts",
    "app/modules/gamma/tests/gamma.test.ts",
  ];
}

function runModuleIsolationCheck(dir: string): readonly string[] {
  const testFiles = setupModularRepo(dir);
  const initial = planTestFileCache(dir, collectRepoSnapshot(dir), {
    cacheKey: "unit-files",
    envSalt: "full",
    testFiles,
  });
  recordPassedTestFiles(dir, initial, { cacheKey: "unit-files", passedFiles: testFiles });
  gitCommit(dir, "app/modules/alpha/index.ts", "export const alpha = 2;\n");
  const after = planTestFileCache(dir, collectRepoSnapshot(dir), {
    cacheKey: "unit-files",
    envSalt: "full",
    testFiles,
  });
  return after.uncached.map((entry) => entry.file);
}

it(
  "invalidates only affected module and transitive dependents while keeping unrelated tests cached",
  { timeout: 15_000 },
  () => {
    expect.hasAssertions();
    const dir = mkdtempSync(path.join(tmpdir(), "test-cache-mod-"));
    try {
      expect(runModuleIsolationCheck(dir)).toStrictEqual([
        "app/modules/alpha/tests/alpha.test.ts",
        "app/modules/beta/tests/beta.test.ts",
      ]);
    } finally {
      removeTempDir(dir);
    }
  },
);

function runPartialFailureCheck(dir: string): {
  readonly passedCount: number;
  readonly remaining: readonly string[];
} {
  const testFiles = setupModularRepo(dir);
  const plan = planTestFileCache(dir, collectRepoSnapshot(dir), { cacheKey: "sim-files", envSalt: "deep", testFiles });
  const report = path.join(dir, "vitest-report.json");
  writeFileSync(
    report,
    JSON.stringify({
      testResults: [
        { name: path.join(dir, "app/modules/alpha/tests/alpha.test.ts"), status: "passed" },
        { name: path.join(dir, "app/modules/beta/tests/beta.test.ts"), status: "failed" },
        { name: path.join(dir, "app/modules/gamma/tests/gamma.test.ts"), status: "passed" },
      ],
    }),
    "utf8",
  );
  const passedCount = recordPassedTestFiles(dir, plan, {
    cacheKey: "sim-files",
    passedFiles: parsePassedVitestFiles(dir, report),
  });
  const retry = planTestFileCache(dir, collectRepoSnapshot(dir), { cacheKey: "sim-files", envSalt: "deep", testFiles });
  return { passedCount, remaining: retry.uncached.map((entry) => entry.file) };
}

it("records passed files on partial suite failure so retries run only failed files", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "test-cache-partial-"));
  try {
    const outcome = runPartialFailureCheck(dir);
    expect(outcome.passedCount).toBe(TWO);
    expect(outcome.remaining).toStrictEqual(["app/modules/beta/tests/beta.test.ts"]);
  } finally {
    removeTempDir(dir);
  }
});

function dirtyClosureFlags(dir: string): { readonly flags: readonly boolean[]; readonly recorded: number } {
  const testFiles = setupModularRepo(dir);
  writeFileSync(path.join(dir, "app/modules/alpha/index.ts"), "export const alpha = 99;\n", "utf8");
  const plan = planTestFileCache(dir, collectRepoSnapshot(dir), { cacheKey: "unit-files", envSalt: "full", testFiles });
  const flags = testFiles.map((file) => {
    const fp = plan.fingerprints.get(file) ?? null;
    if (fp === null) {
      return false;
    }
    return fp.clean;
  });
  return { flags, recorded: recordPassedTestFiles(dir, plan, { cacheKey: "unit-files", passedFiles: testFiles }) };
}

it("marks only dirty-closure tests unclean while unrelated clean tests stay cacheable", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "test-cache-dirty-"));
  try {
    const { flags, recorded } = dirtyClosureFlags(dir);
    expect(flags).toStrictEqual([false, false, true]);
    expect(recorded).toBe(ONE);
  } finally {
    removeTempDir(dir);
  }
});
