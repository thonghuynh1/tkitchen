import type { ChangedFile, StampKind } from "./sim-stamp.ts";
import { cachedPassHead, recordKindStamp, resolveScopeFiles, shouldRecordStamp } from "./sim-stamp.ts";
import { computeFullTestFingerprint, isFullCacheHit, recordFullTestPass, shortHash } from "./check-cache.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

interface ScopeOptions {
  readonly baseRef?: string;
  readonly dryRun?: boolean;
  readonly forceFull?: boolean;
  readonly kind?: StampKind;
  readonly noCache?: boolean;
  readonly passthrough?: readonly string[];
}

interface ScopePlan {
  readonly directTests: readonly string[];
  readonly files: readonly string[];
  readonly ignored: readonly string[];
}

interface RunRequest {
  readonly args: readonly string[];
  readonly full: boolean;
  readonly kind: StampKind;
  readonly passthrough: readonly string[];
}

const IGNORED_PREFIXES = [".scratch/", ".verification-evidence/", "docs/"] as const;
const FAST_UNIT_PROJECTS = "--project app --project lint --passWithNoTests".split(" ");
const SIM_CONFIG_ARGS = ["--config", "vitest.sim.config.ts"] as const;
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const UNIT_TEST_FILE = /\.test\.(?:[cm]?[jt]sx?)$/u;
const SIM_TEST_FILE = /\.sim\.ts$/u;
const MODULE_PATH = /^modules\/(?<module>[^/]+)\//u;
const SMOKE_TIMEOUT_MS = "15000";
const SHORT_SHA_START = 0;
const SHORT_SHA_LEN = 7;
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SUCCESS = 0;
const FAILURE = 1;

function normalizePath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}
function isIgnored(filePath: string): boolean {
  return IGNORED_PREFIXES.some((prefix) => filePath.startsWith(prefix)) || !CODE_FILE.test(filePath);
}
function existingPath(cwd: string, filePath: string): readonly string[] {
  if (existsSync(path.join(cwd, filePath))) {
    return [filePath];
  }
  return [];
}
function matchGroup(pattern: Readonly<RegExp>, text: string, key: string): string {
  const match = pattern.exec(text);
  if (match === null) {
    return "";
  }
  const { groups } = match;
  if (groups) {
    return groups[key] ?? "";
  }
  return "";
}
function listMatchingFiles(rootDir: string, relDir: string, matcher: Readonly<RegExp>): readonly string[] {
  const absoluteDir = path.join(rootDir, relDir);
  if (!existsSync(absoluteDir)) {
    return [];
  }
  return readdirSync(absoluteDir, { encoding: "utf8", recursive: true })
    .map((entry) => normalizePath(path.posix.join(relDir, normalizePath(entry))))
    .filter((filePath) => matcher.test(filePath));
}
function unitFilesForScript(cwd: string, filePath: string): readonly string[] {
  const baseName = path.posix.basename(filePath);
  const stem = baseName.replace(/\.(?:[cm]?[jt]s)$/u, "");
  return listMatchingFiles(cwd, "scripts/tests", UNIT_TEST_FILE).filter((testFile) => {
    const body = readFileSync(path.join(cwd, testFile), "utf8");
    return testFile.endsWith(`/${stem}.test.ts`) || body.includes(baseName);
  });
}
function extraUnitFiles(cwd: string, filePath: string): readonly string[] {
  if (filePath.startsWith("src/")) {
    return listMatchingFiles(cwd, "src", UNIT_TEST_FILE);
  }
  if (filePath.startsWith("lint/")) {
    return listMatchingFiles(cwd, "lint", UNIT_TEST_FILE);
  }
  return [];
}
function unitFilesForChange(cwd: string, filePath: string): readonly string[] {
  if (UNIT_TEST_FILE.test(filePath)) {
    return existingPath(cwd, filePath);
  }
  const mod = matchGroup(MODULE_PATH, filePath, "module");
  if (mod !== "") {
    return listMatchingFiles(cwd, `modules/${mod}/tests`, UNIT_TEST_FILE);
  }
  if (filePath.startsWith("scripts/")) {
    return unitFilesForScript(cwd, filePath);
  }
  return extraUnitFiles(cwd, filePath);
}
function simFilesForChange(cwd: string, filePath: string): readonly string[] {
  if (filePath.endsWith(".sim.ts")) {
    return existingPath(cwd, filePath);
  }
  const mod = matchGroup(MODULE_PATH, filePath, "module");
  if (mod === "") {
    return [];
  }
  return listMatchingFiles(cwd, "sim", SIM_TEST_FILE).filter((simFile) => {
    const body = readFileSync(path.join(cwd, simFile), "utf8");
    return simFile.includes(mod) || body.includes(`modules/${mod}`);
  });
}
function resolveFiles(cwd: string, filePath: string, kind: StampKind): readonly string[] {
  if (kind === "sim") {
    return simFilesForChange(cwd, filePath);
  }
  return unitFilesForChange(cwd, filePath);
}
function isDirectUnitTest(cwd: string, filePath: string, kind: StampKind): boolean {
  return kind === "unit" && UNIT_TEST_FILE.test(filePath) && existsSync(path.join(cwd, filePath));
}
function sortUnique(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
}
function planDirectScope(cwd: string, changed: readonly ChangedFile[], kind: StampKind): ScopePlan {
  const normalized = changed.map((file) => normalizePath(file.path));
  const ignored = sortUnique(normalized.filter((filePath) => isIgnored(filePath)));
  const active = normalized.filter((filePath) => !isIgnored(filePath));
  const directTests = sortUnique(active.filter((filePath) => isDirectUnitTest(cwd, filePath, kind)));
  const files = sortUnique(active.flatMap((filePath) => resolveFiles(cwd, filePath, kind)));
  return { directTests, files, ignored };
}
function envForRun(kind: StampKind, full: boolean): Readonly<NodeJS.ProcessEnv> {
  if (kind !== "sim") {
    return env;
  }
  if (full) {
    return { ...env, DST_NO_SHRINK: "0", DST_PROFILE: "deep", HEGEL_DEFAULT_PROFILE: "deep" };
  }
  return { ...env, DST_NO_SHRINK: "1", DST_PROFILE: "smoke", HEGEL_DEFAULT_PROFILE: "smoke", SIM_NO_SHRINK: "1" };
}
function projectArgsFor(kind: StampKind, full: boolean): readonly string[] {
  if (kind === "unit") {
    if (full) {
      return [];
    }
    return FAST_UNIT_PROJECTS;
  }
  if (full) {
    return SIM_CONFIG_ARGS;
  }
  return [...SIM_CONFIG_ARGS, "--testTimeout", SMOKE_TIMEOUT_MS];
}
function runAndStamp(cwd: string, request: RunRequest): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const run = spawnSync(process.execPath, [vitestEntry, ...request.args, ...request.passthrough], {
    cwd,
    env: envForRun(request.kind, request.full),
    stdio: "inherit",
  });
  const code = run.status ?? FAILURE;
  if (code === SUCCESS && shouldRecordStamp(request.passthrough)) {
    recordKindStamp(cwd, request.kind, request.full);
  }
  return code;
}
function executeDirectPlan(
  cwd: string,
  plan: ScopePlan,
  options: { readonly kind: StampKind; readonly passthrough: readonly string[] },
): number {
  const code = runAndStamp(cwd, {
    args: ["run", ...projectArgsFor(options.kind, false), ...plan.files],
    full: false,
    kind: options.kind,
    passthrough: options.passthrough,
  });
  if (code === SUCCESS && options.kind === "unit" && plan.directTests.length > ZERO) {
    return runAndStamp(cwd, {
      args: ["run", "--project", "browser", "--passWithNoTests", ...plan.directTests],
      full: false,
      kind: "unit",
      passthrough: options.passthrough,
    });
  }
  return code;
}
function runDirect(cwd: string, plan: ScopePlan, options: ScopeOptions): number {
  const kind = options.kind ?? "unit";
  if (options.dryRun === true) {
    return SUCCESS;
  }
  if (plan.files.length === ZERO) {
    recordKindStamp(cwd, kind, false);
    return SUCCESS;
  }
  return executeDirectPlan(cwd, plan, { kind, passthrough: options.passthrough ?? [] });
}
function runScoped(cwd: string, kind: StampKind, options: ScopeOptions): number {
  const cached = cachedPassHead(cwd, kind, options.dryRun === true);
  if (cached !== null) {
    console.log(`${kind}: PASS (cached for ${cached.slice(SHORT_SHA_START, SHORT_SHA_LEN)})`);
    return SUCCESS;
  }
  const { baseLabel, files } = resolveScopeFiles(cwd, options.baseRef ?? "", kind);
  const plan = planDirectScope(cwd, files, kind);
  if (plan.files.length === ZERO) {
    console.log(`${kind}: 0 direct test files against ${baseLabel}, skipping`);
  } else {
    console.log(
      `${kind}: running ${String(plan.files.length)} direct test file(s) against ${baseLabel}:\n  ${plan.files.join("\n  ")}`,
    );
  }
  return runDirect(cwd, plan, options);
}
const GLOSSARY_POLICY = { extraCodeFiles: ["GLOSSARY.md"] } as const;
function runFullTests(cwd: string, kind: StampKind, options: ScopeOptions): number {
  const passthrough = options.passthrough ?? [];
  const cacheable = shouldRecordStamp(passthrough);
  const fp = computeFullTestFingerprint(cwd, { baseEnv: env, kind, passthrough, policy: GLOSSARY_POLICY });
  if (cacheable && isFullCacheHit(cwd, fp, options)) {
    console.log(`${kind}: PASS (cached ${shortHash(fp.hash)})`);
    return SUCCESS;
  }
  const code = runAndStamp(cwd, { args: ["run", ...projectArgsFor(kind, true)], full: true, kind, passthrough });
  if (cacheable) {
    recordFullTestPass(cwd, fp, code);
  }
  return code;
}
function runScopedTests(cwd: string, options: ScopeOptions = {}): number {
  const kind = options.kind ?? "unit";
  if (options.forceFull === true) {
    return runFullTests(cwd, kind, options);
  }
  return runScoped(cwd, kind, options);
}
function readBaseFlag(flags: readonly string[]): string {
  const index = flags.indexOf("--base");
  if (index < ZERO) {
    return "";
  }
  const value = flags[index + ONE] ?? "";
  if (value === "") {
    throw new Error("--base expects a ref");
  }
  return value;
}
function parseScopeKind(flags: readonly string[]): StampKind {
  if (flags.includes("--sim")) {
    return "sim";
  }
  return "unit";
}
function splitScopeArgv(argv: readonly string[]): readonly [readonly string[], readonly string[]] {
  const sep = argv.indexOf("--");
  if (sep >= ZERO) {
    return [argv.slice(ZERO, sep), argv.slice(sep + ONE)];
  }
  return [argv, []];
}
function parseScopeArgs(argv: readonly string[]): ScopeOptions {
  const [flags, passthrough] = splitScopeArgv(argv);
  const base: ScopeOptions = {
    baseRef: readBaseFlag(flags),
    dryRun: flags.includes("--dry-run"),
    forceFull: flags.includes("--full"),
    kind: parseScopeKind(flags),
    passthrough,
  };
  if (flags.includes("--no-cache")) {
    return { ...base, noCache: true };
  }
  return base;
}
if ((process.argv[ONE] ?? "") !== "" && import.meta.url === pathToFileURL(path.resolve(process.argv[ONE] ?? "")).href) {
  try {
    process.exitCode = runScopedTests(process.cwd(), parseScopeArgs(process.argv.slice(TWO)));
  } catch (error: unknown) {
    console.error(String(error));
    process.exitCode = FAILURE;
  }
}
export { shouldRecordStamp } from "./sim-stamp.ts";
export { parseScopeArgs, planDirectScope, runScopedTests };
export type { ScopeOptions, ScopePlan };
