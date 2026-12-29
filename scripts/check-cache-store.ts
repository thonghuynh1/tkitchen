import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";

interface RepoSnapshot {
  readonly dirtyPaths: ReadonlySet<string>;
  readonly entries: ReadonlyMap<string, string>;
  readonly ok: boolean;
}

interface CacheRecordFile {
  readonly entries: Readonly<Record<string, number>>;
  readonly version: number;
}

const CACHE_FILE_VERSION = 1;
const CACHE_DIR_NAME = "check-cache";
const MAX_CACHED_ENTRIES = 64;
const MAX_BATCH_ENTRIES = 4096;
const MAX_GIT_BUFFER = 33_554_432;
const SUCCESS = 0;
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const TAB_INDEX_NONE = -1;
const STATUS_PREFIX_LEN = 3;
const SCRATCH_PREFIXES = [".scratch/", ".verification-evidence/"] as const;

function normalizePath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function isScratchPath(relPath: string): boolean {
  const normalized = normalizePath(relPath);
  return SCRATCH_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function runGit(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const outcome = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_GIT_BUFFER });
  return { ok: outcome.status === SUCCESS, stdout: outcome.stdout };
}

function sha256File(absPath: string): string | null {
  if (!existsSync(absPath)) {
    return null;
  }
  const stat = lstatSync(absPath);
  if (stat.isSymbolicLink()) {
    return `symlink:${createHash("sha256").update(readlinkSync(absPath, "utf8")).digest("hex")}`;
  }
  if (!stat.isFile()) {
    return null;
  }
  return `dirty:${createHash("sha256").update(readFileSync(absPath)).digest("hex")}`;
}

const RENAME_OR_COPY = /[RC]/u;

function cleanNonScratchPath(rawPath: string): string | null {
  const normalized = normalizePath(rawPath);
  if (normalized === "" || isScratchPath(normalized)) {
    return null;
  }
  return normalized;
}

function parseLsTreeLine(record: string): readonly [string, string] | null {
  const tabIndex = record.indexOf("\t");
  if (tabIndex === TAB_INDEX_NONE) {
    return null;
  }
  const oid = record.slice(ZERO, tabIndex).split(" ")[TWO] ?? "";
  const relPath = cleanNonScratchPath(record.slice(tabIndex + ONE));
  if (oid === "" || relPath === null) {
    return null;
  }
  return [relPath, `blob:${oid}`];
}

function readTrackedEntries(cwd: string): Map<string, string> | null {
  const outcome = runGit(cwd, ["ls-tree", "-r", "-z", "HEAD"]);
  if (!outcome.ok) {
    return null;
  }
  const entries = new Map<string, string>();
  for (const record of outcome.stdout.split("\0")) {
    const parsed = parseLsTreeLine(record);
    if (parsed !== null) {
      entries.set(parsed[ZERO], parsed[ONE]);
    }
  }
  return entries;
}

function nextPorcelainMode(statusCode: string): "expect-old" | "normal" {
  if (RENAME_OR_COPY.test(statusCode)) {
    return "expect-old";
  }
  return "normal";
}

function parsePorcelainToken(
  token: string,
  expectOldPath: "expect-old" | "normal",
): { readonly nextMode: "expect-old" | "normal"; readonly path: string | null } {
  if (expectOldPath === "expect-old") {
    return { nextMode: "normal", path: cleanNonScratchPath(token) };
  }
  if (token.length < STATUS_PREFIX_LEN) {
    return { nextMode: "normal", path: null };
  }
  return { nextMode: nextPorcelainMode(token.slice(ZERO, TWO)), path: cleanNonScratchPath(token.slice(THREE)) };
}

function parsePorcelainPaths(stdout: string): readonly string[] {
  const paths = new Set<string>();
  let mode: "expect-old" | "normal" = "normal";
  for (const token of stdout.split("\0")) {
    const parsed = parsePorcelainToken(token, mode);
    mode = parsed.nextMode;
    if (parsed.path !== null) {
      paths.add(parsed.path);
    }
  }
  return [...paths];
}

function dirtyDigests(cwd: string, dirtyPaths: ReadonlySet<string>): ReadonlyMap<string, string | null> {
  const digests = new Map<string, string | null>();
  for (const relPath of dirtyPaths) {
    digests.set(relPath, sha256File(path.join(cwd, relPath)));
  }
  return digests;
}

function mergeDirtyDigests(
  tracked: ReadonlyMap<string, string>,
  digests: ReadonlyMap<string, string | null>,
): ReadonlyMap<string, string> {
  const entries = new Map(tracked);
  for (const [relPath, digest] of digests) {
    if (digest === null) {
      entries.delete(relPath);
    } else {
      entries.set(relPath, digest);
    }
  }
  return entries;
}

function applyDirtyOverlay(
  cwd: string,
  tracked: ReadonlyMap<string, string>,
): { readonly dirtyPaths: ReadonlySet<string>; readonly entries: ReadonlyMap<string, string> } | null {
  const status = runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]);
  if (!status.ok) {
    return null;
  }
  const dirtyPaths = new Set<string>(parsePorcelainPaths(status.stdout));
  return { dirtyPaths, entries: mergeDirtyDigests(tracked, dirtyDigests(cwd, dirtyPaths)) };
}

function collectRepoSnapshot(cwd: string): RepoSnapshot {
  const tracked = readTrackedEntries(cwd);
  if (tracked === null) {
    return { dirtyPaths: new Set(), entries: new Map(), ok: false };
  }
  const overlaid = applyDirtyOverlay(cwd, tracked);
  if (overlaid === null) {
    return { dirtyPaths: new Set(), entries: new Map(), ok: false };
  }
  return { dirtyPaths: overlaid.dirtyPaths, entries: overlaid.entries, ok: true };
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeCacheStepName(step: string): string {
  return step.replaceAll(/[^a-zA-Z0-9._-]/gu, "_");
}

function cacheDirFor(cwd: string): string {
  const outcome = runGit(cwd, ["rev-parse", "--git-common-dir"]);
  const trimmed = outcome.stdout.trim();
  if (outcome.ok && trimmed !== "") {
    return path.resolve(cwd, trimmed, CACHE_DIR_NAME);
  }
  return path.resolve(cwd, ".git", CACHE_DIR_NAME);
}

function cacheFilePath(cwd: string, step: string): string {
  return path.join(cacheDirFor(cwd), `${safeCacheStepName(step)}.json`);
}

function parseEntries(rawEntries: unknown): Record<string, number> {
  if (!isPlainRecord(rawEntries)) {
    return {};
  }
  const parsedMap: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawEntries)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      parsedMap[key] = value;
    }
  }
  return parsedMap;
}

function readCacheFile(filePath: string): Record<string, number> {
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (!isPlainRecord(parsed) || parsed["version"] !== CACHE_FILE_VERSION) {
      return {};
    }
    return parseEntries(parsed["entries"]);
  } catch {
    return {};
  }
}

function compareCacheEntry(left: readonly [string, number], right: readonly [string, number]): number {
  return right[ONE] - left[ONE];
}

function pruneEntries(
  entries: Readonly<Record<string, number>>,
  limit: number = MAX_CACHED_ENTRIES,
): Record<string, number> {
  const sorted = Object.entries(entries).toSorted(compareCacheEntry).slice(ZERO, limit);
  const pruned: Record<string, number> = {};
  for (const [key, timestamp] of sorted) {
    pruned[key] = timestamp;
  }
  return pruned;
}

function readCachedHashes(cwd: string, step: string): ReadonlySet<string> {
  const entries = readCacheFile(cacheFilePath(cwd, step));
  return new Set(Object.keys(entries));
}

function hasCachedPass(cwd: string, step: string, hash: string): boolean {
  if (hash === "") {
    return false;
  }
  return Object.hasOwn(readCacheFile(cacheFilePath(cwd, step)), hash);
}

function writeCacheEntries(cacheFile: string, entries: Readonly<Record<string, number>>, limit: number): void {
  mkdirSync(path.dirname(cacheFile), { recursive: true });
  const next: CacheRecordFile = { entries: pruneEntries(entries, limit), version: CACHE_FILE_VERSION };
  const tmpFile = `${cacheFile}.${String(process.pid)}.${String(Date.now())}.tmp`;
  writeFileSync(tmpFile, `${JSON.stringify(next, null, TWO)}\n`, "utf8");
  renameSync(tmpFile, cacheFile);
}

function recordCachedPass(cwd: string, step: string, hash: string): void {
  if (hash === "") {
    return;
  }
  const cacheFile = cacheFilePath(cwd, step);
  writeCacheEntries(cacheFile, { ...readCacheFile(cacheFile), [hash]: Date.now() }, MAX_CACHED_ENTRIES);
}

function recordCachedPasses(cwd: string, step: string, hashes: readonly string[]): void {
  const valid = hashes.filter((hash) => hash !== "");
  if (valid.length === ZERO) {
    return;
  }
  const cacheFile = cacheFilePath(cwd, step);
  const merged: Record<string, number> = { ...readCacheFile(cacheFile) };
  const now = Date.now();
  for (const hash of valid) {
    merged[hash] = now;
  }
  writeCacheEntries(cacheFile, merged, MAX_BATCH_ENTRIES);
}

export {
  cacheDirFor,
  collectRepoSnapshot,
  hasCachedPass,
  isScratchPath,
  normalizePath,
  readCachedHashes,
  recordCachedPass,
  recordCachedPasses,
};
export type { RepoSnapshot };
