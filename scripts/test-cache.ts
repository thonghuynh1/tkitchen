import { existsSync, readFileSync } from "node:fs";
import { normalizePath, readCachedHashes } from "./check-cache-store.ts";
import type { RepoSnapshot } from "./check-cache-store.ts";
import { createHash } from "node:crypto";
import path from "node:path";

interface TestFileCacheOptions {
  readonly cacheKey: string;
  readonly envSalt: string;
  readonly globalSaltFiles?: readonly string[];
  readonly moduleRoot?: string;
  readonly testFiles: readonly string[];
}

interface TestFileFingerprint {
  readonly clean: boolean;
  readonly file: string;
  readonly hash: string;
}

interface TestFileCachePlan {
  readonly cached: readonly TestFileFingerprint[];
  readonly fingerprints: ReadonlyMap<string, TestFileFingerprint>;
  readonly uncached: readonly TestFileFingerprint[];
}

interface ClosureContext {
  readonly cwd: string;
  readonly globalSalts: readonly string[];
  readonly importsCache: ReadonlyMap<string, readonly string[]>;
  readonly moduleFiles: ReadonlyMap<string, readonly string[]>;
  readonly moduleRoot: string;
  readonly snapshot: RepoSnapshot;
}

interface WalkState {
  readonly expandedModules: ReadonlySet<string>;
  readonly queue: readonly string[];
  readonly visited: ReadonlySet<string>;
}

const CACHE_SCHEMA_VERSION = "v1";
const ZERO = 0;
const FIRST_GROUP = 1;
const DEFAULT_MODULE_ROOT = "app/modules/";
const DEFAULT_GLOBAL_TEST_SALT = [
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "vitest.config.ts",
  "vitest.sim.config.ts",
  "scripts/check-cache.ts",
  "scripts/check-cache-store.ts",
  "scripts/test-cache.ts",
  "scripts/test-cache-runner.ts",
  "scripts/test-scope.ts",
  "scripts/dst-trace-reporter.ts",
  "scripts/resource-budget.ts",
] as const;
const RESOLVE_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.mjs",
] as const;
const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/u;
const IMPORT_PATTERNS = [
  /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["'](?<spec>[^"']+)["']/gu,
  /(?:import|require)\(\s*["'](?<spec>[^"']+)["']\s*\)/gu,
] as const;

function collectPatternSpecs(source: string, pattern: Readonly<RegExp>, specs: Set<string>): void {
  for (const match of source.matchAll(pattern)) {
    const spec = match[FIRST_GROUP] ?? "";
    if (spec !== "") {
      specs.add(spec);
    }
  }
}

function extractRawSpecifiers(source: string): readonly string[] {
  const specs = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    collectPatternSpecs(source, pattern, specs);
  }
  return [...specs];
}

function candidateBasePath(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) {
    return normalizePath(`src/${specifier.slice("@/".length)}`);
  }
  if (specifier.startsWith(".")) {
    return normalizePath(path.posix.join(path.posix.dirname(fromFile), specifier));
  }
  return null;
}

function jsToTsAlias(candidate: string): readonly string[] {
  if (candidate.endsWith(".js")) {
    return [candidate, `${candidate.slice(ZERO, -".js".length)}.ts`, `${candidate.slice(ZERO, -".js".length)}.tsx`];
  }
  if (candidate.endsWith(".mjs")) {
    return [candidate, `${candidate.slice(ZERO, -".mjs".length)}.mts`];
  }
  return [candidate];
}

function resolveVariant(variant: string, entries: ReadonlyMap<string, string>): string | null {
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = normalizePath(`${variant}${suffix}`);
    if (entries.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveSpecifier(fromFile: string, specifier: string, entries: ReadonlyMap<string, string>): string | null {
  const base = candidateBasePath(fromFile, specifier);
  if (base === null) {
    return null;
  }
  for (const variant of jsToTsAlias(base)) {
    const found = resolveVariant(variant, entries);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function readDirectImports(cwd: string, relPath: string, entries: ReadonlyMap<string, string>): readonly string[] {
  const absPath = path.join(cwd, relPath);
  if (!CODE_EXT.test(relPath) || !existsSync(absPath)) {
    return [];
  }
  return extractRawSpecifiers(readFileSync(absPath, "utf8"))
    .map((spec) => resolveSpecifier(relPath, spec, entries))
    .filter((resolved): resolved is string => resolved !== null);
}

function buildImportsMap(cwd: string, snapshot: RepoSnapshot): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, readonly string[]>();
  for (const relPath of snapshot.entries.keys()) {
    if (CODE_EXT.test(relPath)) {
      map.set(relPath, readDirectImports(cwd, relPath, snapshot.entries));
    }
  }
  return map;
}

function moduleOf(relPath: string, moduleRoot: string): string | null {
  if (!relPath.startsWith(moduleRoot)) {
    return null;
  }
  const rest = relPath.slice(moduleRoot.length);
  const slash = rest.indexOf("/");
  if (slash <= ZERO) {
    return null;
  }
  return rest.slice(ZERO, slash);
}

function isModuleTestFile(relPath: string, moduleRoot: string, mod: string): boolean {
  return relPath.startsWith(`${moduleRoot}${mod}/tests/`);
}

function buildModuleIndex(snapshot: RepoSnapshot, moduleRoot: string): ReadonlyMap<string, readonly string[]> {
  const byModule = new Map<string, string[]>();
  for (const relPath of snapshot.entries.keys()) {
    const mod = moduleOf(relPath, moduleRoot);
    if (mod !== null && !isModuleTestFile(relPath, moduleRoot, mod)) {
      const list = byModule.get(mod) ?? [];
      list.push(relPath);
      byModule.set(mod, list);
    }
  }
  return byModule;
}

function moduleNeighbors(
  context: ClosureContext,
  relPath: string,
  expandedModules: ReadonlySet<string>,
): {
  readonly added: readonly string[];
  readonly mod: string | null;
} {
  const mod = moduleOf(relPath, context.moduleRoot);
  if (mod === null || isModuleTestFile(relPath, context.moduleRoot, mod) || expandedModules.has(mod)) {
    return { added: [], mod: null };
  }
  return { added: context.moduleFiles.get(mod) ?? [], mod };
}

function addExpandedModule(expandedModules: ReadonlySet<string>, mod: string | null): ReadonlySet<string> {
  if (mod === null) {
    return expandedModules;
  }
  return new Set([...expandedModules, mod]);
}

function stepWalk(context: ClosureContext, state: WalkState): WalkState {
  const [current = "", ...rest] = state.queue;
  if (current === "") {
    return state;
  }
  const expanded = moduleNeighbors(context, current, state.expandedModules);
  const neighbors = [...expanded.added, ...(context.importsCache.get(current) ?? [])];
  const unseen = neighbors.filter((dep) => !state.visited.has(dep));
  return {
    expandedModules: addExpandedModule(state.expandedModules, expanded.mod),
    queue: [...rest, ...unseen],
    visited: new Set([...state.visited, ...unseen]),
  };
}

function collectClosureFiles(context: ClosureContext, testFile: string): readonly string[] {
  let state: WalkState = {
    expandedModules: new Set(),
    queue: [testFile],
    visited: new Set([testFile, ...context.globalSalts]),
  };
  while (state.queue.length > ZERO) {
    state = stepWalk(context, state);
  }
  return [...state.visited].toSorted((left, right) => left.localeCompare(right));
}

function computeFileFingerprint(
  context: ClosureContext,
  testFile: string,
  options: TestFileCacheOptions,
): TestFileFingerprint {
  const closure = collectClosureFiles(context, testFile);
  const hasher = createHash("sha256");
  const header = `${CACHE_SCHEMA_VERSION}\0${process.version}\0${process.platform}\0${options.cacheKey}\0${options.envSalt}\0${testFile}\n`;
  hasher.update(header);
  let clean = context.snapshot.ok;
  for (const relPath of closure) {
    hasher.update(`F\0${relPath}\0${context.snapshot.entries.get(relPath) ?? ""}\n`);
    if (context.snapshot.dirtyPaths.has(relPath)) {
      clean = false;
    }
  }
  return { clean, file: testFile, hash: hasher.digest("hex") };
}

function createClosureContext(cwd: string, snapshot: RepoSnapshot, options: TestFileCacheOptions): ClosureContext {
  const moduleRoot = options.moduleRoot ?? DEFAULT_MODULE_ROOT;
  const salts = [...new Set([...DEFAULT_GLOBAL_TEST_SALT, ...(options.globalSaltFiles ?? [])])];
  return {
    cwd,
    globalSalts: salts.filter((relPath) => snapshot.entries.has(relPath)),
    importsCache: buildImportsMap(cwd, snapshot),
    moduleFiles: buildModuleIndex(snapshot, moduleRoot),
    moduleRoot,
    snapshot,
  };
}

function partitionFingerprints(
  fingerprints: readonly TestFileFingerprint[],
  known: ReadonlySet<string>,
): TestFileCachePlan {
  const byFile = new Map(fingerprints.map((fp) => [fp.file, fp]));
  const cached = fingerprints.filter((fp) => known.has(fp.hash));
  const uncached = fingerprints.filter((fp) => !known.has(fp.hash));
  return { cached, fingerprints: byFile, uncached };
}

function planTestFileCache(cwd: string, snapshot: RepoSnapshot, options: TestFileCacheOptions): TestFileCachePlan {
  const context = createClosureContext(cwd, snapshot, options);
  const known = readCachedHashes(cwd, options.cacheKey);
  const fingerprints = options.testFiles.map((rawFile) =>
    computeFileFingerprint(context, normalizePath(rawFile), options),
  );
  return partitionFingerprints(fingerprints, known);
}

export { planTestFileCache };
export type { TestFileCacheOptions, TestFileCachePlan, TestFileFingerprint };
