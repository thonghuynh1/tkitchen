import type { TestFileCacheOptions, TestFileCachePlan } from "./test-cache.ts";
import { collectRepoSnapshot, hasCachedPass, normalizePath, recordCachedPasses } from "./check-cache-store.ts";
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { FullTestFingerprint } from "./check-cache.ts";
import type { RepoSnapshot } from "./check-cache-store.ts";
import path from "node:path";
import { planTestFileCache } from "./test-cache.ts";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

interface VitestPartialRun {
  readonly baseArgs: readonly string[];
  readonly cacheKey: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly passthrough: readonly string[];
  readonly plan: TestFileCachePlan;
}

interface FullPerFileConfig {
  readonly baseArgs: readonly string[];
  readonly cacheKey: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly envSalt: string;
  readonly globalSaltFiles?: readonly string[];
  readonly kindLabel: string;
  readonly moduleRoot?: string;
  readonly passthrough: readonly string[];
  readonly testFiles: readonly string[];
}

interface FullSuiteRunRequest {
  readonly allowPerFile: boolean;
  readonly baseArgs: readonly string[];
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly globalSaltFiles?: readonly string[];
  readonly kind: "sim" | "unit";
  readonly moduleRoot?: string;
  readonly passthrough: readonly string[];
}

const ZERO = 0;
const TEN = 10;
const SUCCESS = 0;
const FAILURE = 1;
const UNIT_TEST_EXT = /\.test\.(?:[cm]?[jt]sx?)$/u;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractPassedFileName(cwd: string, entry: unknown): string | null {
  if (!isRecord(entry) || entry["status"] !== "passed" || typeof entry["name"] !== "string") {
    return null;
  }
  return normalizePath(path.relative(cwd, entry["name"]));
}

function parsePassedVitestFiles(cwd: string, reportPath: string): readonly string[] {
  if (!existsSync(reportPath)) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(reportPath, "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed["testResults"])) {
      return [];
    }
    return parsed["testResults"]
      .map((entry) => extractPassedFileName(cwd, entry))
      .filter((name): name is string => name !== null);
  } catch {
    return [];
  }
}

function cleanHashForFile(plan: TestFileCachePlan, file: string): string | null {
  const fp = plan.fingerprints.get(normalizePath(file)) ?? null;
  if (fp === null) {
    return null;
  }
  if (!fp.clean) {
    return null;
  }
  return fp.hash;
}

function recordPassedTestFiles(
  cwd: string,
  plan: TestFileCachePlan,
  options: { readonly cacheKey: string; readonly passedFiles: readonly string[] },
): number {
  const hashes = options.passedFiles
    .map((file) => cleanHashForFile(plan, file))
    .filter((hash): hash is string => hash !== null);
  recordCachedPasses(cwd, options.cacheKey, hashes);
  return hashes.length;
}

function hasCustomReporter(passthrough: readonly string[], runEnv: Readonly<NodeJS.ProcessEnv>): boolean {
  const hasTrace = (runEnv["DST_TRACE_OUT"] ?? "") !== "";
  const hasFlag = passthrough.some((arg) => arg === "-r" || arg === "--reporter" || arg.startsWith("--reporter="));
  return hasTrace || hasFlag;
}

function buildReporterArgs(useJson: boolean, reportPath: string): readonly string[] {
  if (!useJson) {
    return [];
  }
  return ["--reporter=default", "--reporter=json", `--outputFile.json=${reportPath}`];
}

function persistRunPasses(
  cwd: string,
  run: VitestPartialRun,
  outcome: { readonly code: number; readonly reportPath: string; readonly useJson: boolean },
): void {
  if (outcome.useJson) {
    const passedFiles = parsePassedVitestFiles(cwd, outcome.reportPath);
    recordPassedTestFiles(cwd, run.plan, { cacheKey: run.cacheKey, passedFiles });
    rmSync(outcome.reportPath, { force: true });
    return;
  }
  if (outcome.code === SUCCESS) {
    const files = run.plan.uncached.map((entry) => entry.file);
    recordPassedTestFiles(cwd, run.plan, { cacheKey: run.cacheKey, passedFiles: files });
  }
}

function runVitestWithFileCache(cwd: string, run: VitestPartialRun): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const reportPath = path.join(tmpdir(), `vitest-cache-${String(process.pid)}-${String(Date.now())}.json`);
  const useJson = !hasCustomReporter(run.passthrough, run.env);
  const files = run.plan.uncached.map((entry) => entry.file);
  const args = [vitestEntry, ...run.baseArgs, ...buildReporterArgs(useJson, reportPath), ...run.passthrough, ...files];
  const outcome = spawnSync(process.execPath, args, { cwd, env: run.env, stdio: "inherit" });
  const code = outcome.status ?? FAILURE;
  persistRunPasses(cwd, run, { code, reportPath, useJson });
  return code;
}

function buildPlanOptions(config: FullPerFileConfig): TestFileCacheOptions {
  let options: TestFileCacheOptions = {
    cacheKey: config.cacheKey,
    envSalt: config.envSalt,
    testFiles: config.testFiles,
  };
  if (config.globalSaltFiles) {
    options = { ...options, globalSaltFiles: config.globalSaltFiles };
  }
  if (typeof config.moduleRoot === "string" && config.moduleRoot !== "") {
    options = { ...options, moduleRoot: config.moduleRoot };
  }
  return options;
}

function isModuleOrSrcUnit(relPath: string): boolean {
  return (
    (relPath.startsWith("modules/") || relPath.startsWith("src/") || relPath.startsWith("scripts/tests/")) &&
    UNIT_TEST_EXT.test(relPath)
  );
}

function isLintUnit(relPath: string): boolean {
  return relPath.startsWith("lint/tests/") && relPath.endsWith(".test.js");
}

function discoverFullFiles(snapshot: RepoSnapshot, kind: "sim" | "unit"): readonly string[] {
  const paths = [...snapshot.entries.keys()];
  if (kind === "sim") {
    return paths
      .filter((relPath) => relPath.startsWith("sim/") && relPath.endsWith(".sim.ts"))
      .toSorted((left, right) => left.localeCompare(right));
  }
  return paths
    .filter((relPath) => isModuleOrSrcUnit(relPath) || isLintUnit(relPath))
    .toSorted((left, right) => left.localeCompare(right));
}

function fullEnvSalt(
  kind: "sim" | "unit",
  passthrough: readonly string[],
  runEnv: Readonly<NodeJS.ProcessEnv>,
): string {
  if (kind === "sim") {
    return `deep:${runEnv["DST_PROFILE"] ?? ""}:${runEnv["DST_SEEDS"] ?? ""}`;
  }
  if (passthrough.includes("--coverage")) {
    return "full:coverage";
  }
  return "full";
}

function fileCacheKey(kind: "sim" | "unit"): string {
  if (kind === "sim") {
    return "sim-files";
  }
  return "unit-files";
}

function runPerFileCachedSuite(cwd: string, snapshot: RepoSnapshot, config: FullPerFileConfig): number {
  const plan = planTestFileCache(cwd, snapshot, buildPlanOptions(config));
  if (plan.uncached.length === ZERO) {
    console.log(
      `${config.kindLabel}: PASS (${String(plan.cached.length)}/${String(config.testFiles.length)} files cached)`,
    );
    return SUCCESS;
  }
  console.log(
    `${config.kindLabel}: running ${String(plan.uncached.length)}/${String(config.testFiles.length)} uncached file(s) (${String(plan.cached.length)} cached)`,
  );
  return runVitestWithFileCache(cwd, {
    baseArgs: config.baseArgs,
    cacheKey: config.cacheKey,
    env: config.env,
    passthrough: config.passthrough,
    plan,
  });
}

function buildFullConfig(testFiles: readonly string[], request: FullSuiteRunRequest): FullPerFileConfig {
  let config: FullPerFileConfig = {
    baseArgs: request.baseArgs,
    cacheKey: fileCacheKey(request.kind),
    env: request.env,
    envSalt: fullEnvSalt(request.kind, request.passthrough, request.env),
    kindLabel: request.kind,
    passthrough: request.passthrough,
    testFiles,
  };
  if (request.globalSaltFiles) {
    config = { ...config, globalSaltFiles: request.globalSaltFiles };
  }
  if (typeof request.moduleRoot === "string" && request.moduleRoot !== "") {
    config = { ...config, moduleRoot: request.moduleRoot };
  }
  return config;
}

function tryRunPerFileFull(cwd: string, snapshot: RepoSnapshot, request: FullSuiteRunRequest): number | null {
  if (!request.allowPerFile || !snapshot.ok) {
    return null;
  }
  const testFiles = discoverFullFiles(snapshot, request.kind);
  if (testFiles.length === ZERO) {
    return null;
  }
  return runPerFileCachedSuite(cwd, snapshot, buildFullConfig(testFiles, request));
}

interface FullCachedRun extends FullSuiteRunRequest {
  readonly cacheable: boolean;
  readonly fallback: () => number;
  readonly fingerprint: FullTestFingerprint;
  readonly onPerFilePass?: () => void;
  readonly recordFullPass: (exitCode: number) => void;
}

function hasWholeSuiteHit(cwd: string, options: FullCachedRun): boolean {
  const { fingerprint } = options;
  return (
    options.cacheable && options.allowPerFile && fingerprint.ok && hasCachedPass(cwd, fingerprint.key, fingerprint.hash)
  );
}

function executeFullBody(cwd: string, options: FullCachedRun): number {
  const perFileCode = tryRunPerFileFull(cwd, collectRepoSnapshot(cwd), options);
  if (perFileCode === null) {
    return options.fallback();
  }
  if (perFileCode === SUCCESS && options.onPerFilePass) {
    options.onPerFilePass();
  }
  return perFileCode;
}

function runFullOrFallback(cwd: string, options: FullCachedRun): number {
  if (hasWholeSuiteHit(cwd, options)) {
    console.log(`${options.kind}: PASS (cached ${options.fingerprint.hash.slice(ZERO, TEN)})`);
    return SUCCESS;
  }
  const code = executeFullBody(cwd, options);
  if (options.cacheable) {
    options.recordFullPass(code);
  }
  return code;
}

export {
  discoverFullFiles,
  fileCacheKey,
  fullEnvSalt,
  parsePassedVitestFiles,
  recordPassedTestFiles,
  runFullOrFallback,
  runPerFileCachedSuite,
  runVitestWithFileCache,
  tryRunPerFileFull,
};
export type { FullPerFileConfig, VitestPartialRun };
