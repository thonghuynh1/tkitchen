import {
  collectRepoSnapshot,
  hasCachedPass,
  isScratchPath,
  normalizePath,
  recordCachedPass,
} from "./check-cache-store.ts";
import type { RepoSnapshot } from "./check-cache-store.ts";
import { createHash } from "node:crypto";

type StepCacheBucket = "all-non-scratch" | "canaries" | "code" | "docs" | "web";

interface CachePolicy {
  readonly canaryFiles?: readonly string[];
  readonly canaryPrefixes?: readonly string[];
  readonly extraCodeFiles?: readonly string[];
  readonly extraCodePrefixes?: readonly string[];
  readonly harnessPrefixes?: readonly string[];
  readonly webFiles?: readonly string[];
  readonly webPrefixes?: readonly string[];
}

interface StepFingerprint {
  readonly clean: boolean;
  readonly hash: string;
}

interface FingerprintOptions {
  readonly bucket: StepCacheBucket;
  readonly envSalt?: string;
  readonly policy?: CachePolicy;
  readonly step: string;
}

type BucketMatcher = (relPath: string, policy: CachePolicy) => boolean;

const CACHE_SCHEMA_VERSION = "v1";
const SHORT_HASH_START = 0;
const SHORT_HASH_LEN = 10;
const ZERO = 0;
const EMPTY_POLICY: CachePolicy = {};
const CONTRACT_CODE_PREFIXES = ["api/", "lint/canary/"] as const;
const DOC_PREFIXES = ["docs/"] as const;
const DOC_EXTENSIONS = [".md", ".mdx", ".txt"] as const;
const GLOBAL_SALT_FILES: ReadonlySet<string> = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "scripts/check.ts",
  "scripts/check-cache.ts",
  "scripts/check-cache-store.ts",
  "scripts/sim-stamp.ts",
  "scripts/test-cache.ts",
  "scripts/test-cache-runner.ts",
  "scripts/test-scope.ts",
]);
const DEFAULT_CANARY_FILES = [
  ".oxlintrc.json",
  ".dependency-cruiser.mjs",
  ".dependency-cruiser.aliases.mjs",
  "tsconfig.json",
  "scripts/canaries.ts",
  "scripts/api-report.ts",
] as const;
const DEFAULT_CANARY_PREFIXES = ["lint/", "api/"] as const;
const DEFAULT_WEB_FILES = [
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
  "src/tsconfig.json",
  "components.json",
] as const;
const DEFAULT_WEB_PREFIXES = ["src/"] as const;
const DEFAULT_DOCS_CHECK_FILES: ReadonlySet<string> = new Set([
  ".oxlintrc.json",
  "package.json",
  "scripts/check-docs.ts",
]);
const DEFAULT_DOCS_CHECK_PREFIXES = ["docs/", ".verification-skills/"] as const;
const TEST_OR_SIM_FILE = /\.(?:test|sim)\.(?:[cm]?[jt]sx?)$/u;
const SERVER_OR_ADAPTER_PATH = /(?:^|\/)(?:server|adapters)\.[cm]?[jt]sx?$|\/lib\/(?:server|adapters)\//u;
const MODULE_WEB_PREFIX = /^(?:app\/)?modules\/(?<mod>[^/]+)\//u;

function hasPrefix(relPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => relPath.startsWith(prefix));
}

function matchesExtraCode(relPath: string, policy: CachePolicy): boolean {
  const extraFiles = policy.extraCodeFiles ?? [];
  const extraPrefixes = policy.extraCodePrefixes ?? [];
  return extraFiles.includes(relPath) || hasPrefix(relPath, extraPrefixes);
}

function isContractCodePath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  return hasPrefix(relPath, CONTRACT_CODE_PREFIXES) || matchesExtraCode(relPath, policy);
}

function hasDocExtension(relPath: string): boolean {
  return DOC_EXTENSIONS.some((ext) => relPath.endsWith(ext));
}

function isDocOnlyPath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  const normalized = normalizePath(relPath);
  if (isScratchPath(normalized) || isContractCodePath(normalized, policy)) {
    return false;
  }
  return hasPrefix(normalized, DOC_PREFIXES) || hasDocExtension(normalized);
}

function isCodePath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  const normalized = normalizePath(relPath);
  return !isScratchPath(normalized) && !isDocOnlyPath(normalized, policy);
}

function isGlobalSaltPath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  return GLOBAL_SALT_FILES.has(relPath) || hasPrefix(relPath, policy.harnessPrefixes ?? []);
}

function isCanaryPath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  const files = policy.canaryFiles ?? DEFAULT_CANARY_FILES;
  const prefixes = policy.canaryPrefixes ?? DEFAULT_CANARY_PREFIXES;
  return files.includes(relPath) || hasPrefix(relPath, prefixes);
}

function isSharedModuleWebPath(relPath: string): boolean {
  return MODULE_WEB_PREFIX.test(relPath) && !TEST_OR_SIM_FILE.test(relPath) && !SERVER_OR_ADAPTER_PATH.test(relPath);
}

function isConfiguredWebPath(relPath: string, policy: CachePolicy): boolean {
  const files = policy.webFiles ?? DEFAULT_WEB_FILES;
  const prefixes = policy.webPrefixes ?? DEFAULT_WEB_PREFIXES;
  return files.includes(relPath) || hasPrefix(relPath, prefixes);
}

function isWebPath(relPath: string, policy: CachePolicy = EMPTY_POLICY): boolean {
  return isConfiguredWebPath(relPath, policy) || isSharedModuleWebPath(relPath);
}

function isDocsCheckPath(relPath: string): boolean {
  return (
    DEFAULT_DOCS_CHECK_FILES.has(relPath) || hasPrefix(relPath, DEFAULT_DOCS_CHECK_PREFIXES) || hasDocExtension(relPath)
  );
}

const BUCKET_MATCHERS: Readonly<Record<StepCacheBucket, BucketMatcher>> = {
  "all-non-scratch": () => true,
  canaries: isCanaryPath,
  code: isCodePath,
  docs: isDocsCheckPath,
  web: isWebPath,
};

function matchesBucket(relPath: string, bucket: StepCacheBucket, policy: CachePolicy = EMPTY_POLICY): boolean {
  if (isScratchPath(relPath)) {
    return false;
  }
  if (isGlobalSaltPath(relPath, policy)) {
    return true;
  }
  return BUCKET_MATCHERS[bucket](relPath, policy);
}

function isBucketClean(snapshot: RepoSnapshot, bucket: StepCacheBucket, policy: CachePolicy = EMPTY_POLICY): boolean {
  if (!snapshot.ok) {
    return false;
  }
  if (bucket === "docs") {
    return snapshot.dirtyPaths.size === ZERO;
  }
  return ![...snapshot.dirtyPaths].some((dirtyPath) => matchesBucket(dirtyPath, bucket, policy));
}

function entryHashLine(snapshot: RepoSnapshot, relPath: string, options: FingerprintOptions): string {
  if (matchesBucket(relPath, options.bucket, options.policy)) {
    return `F\0${relPath}\0${snapshot.entries.get(relPath) ?? ""}\n`;
  }
  if (options.bucket === "docs") {
    return `P\0${relPath}\n`;
  }
  return "";
}

function computeBucketFingerprint(snapshot: RepoSnapshot, options: FingerprintOptions): StepFingerprint {
  const hasher = createHash("sha256");
  hasher.update(`${CACHE_SCHEMA_VERSION}\0${process.version}\0${options.step}\0${options.envSalt ?? ""}\n`);
  const sortedPaths = [...snapshot.entries.keys()].toSorted((left, right) => left.localeCompare(right));
  for (const relPath of sortedPaths) {
    const line = entryHashLine(snapshot, relPath, options);
    if (line !== "") {
      hasher.update(line);
    }
  }
  return { clean: isBucketClean(snapshot, options.bucket, options.policy), hash: hasher.digest("hex") };
}

function computeCodeFingerprint(cwd: string, policy: CachePolicy = EMPTY_POLICY): StepFingerprint {
  const snapshot = collectRepoSnapshot(cwd);
  return computeBucketFingerprint(snapshot, { bucket: "code", policy, step: "code" });
}

function fullTestKey(kind: "sim" | "unit"): string {
  if (kind === "sim") {
    return "sim:full";
  }
  return "tests:full";
}

function fullTestSalt(
  kind: "sim" | "unit",
  passthrough: readonly string[],
  baseEnv: Readonly<NodeJS.ProcessEnv>,
): string {
  if (kind === "sim") {
    return `full:${baseEnv["DST_PROFILE"] ?? ""}:${baseEnv["DST_SEEDS"] ?? ""}`;
  }
  if (passthrough.includes("--coverage")) {
    return "full:coverage";
  }
  return "full";
}

interface FullTestFingerprint {
  readonly clean: boolean;
  readonly hash: string;
  readonly key: string;
  readonly ok: boolean;
}

function computeFullTestFingerprint(
  cwd: string,
  options: {
    readonly baseEnv: Readonly<NodeJS.ProcessEnv>;
    readonly kind: "sim" | "unit";
    readonly passthrough: readonly string[];
    readonly policy?: CachePolicy;
  },
): FullTestFingerprint {
  const snapshot = collectRepoSnapshot(cwd);
  const key = fullTestKey(options.kind);
  const envSalt = fullTestSalt(options.kind, options.passthrough, options.baseEnv);
  const fp = computeBucketFingerprint(snapshot, {
    bucket: "code",
    envSalt,
    policy: options.policy ?? EMPTY_POLICY,
    step: key,
  });
  return { clean: fp.clean, hash: fp.hash, key, ok: snapshot.ok };
}

function isFullCacheHit(
  cwd: string,
  fp: FullTestFingerprint,
  options: { readonly dryRun?: boolean; readonly noCache?: boolean },
): boolean {
  return options.dryRun !== true && options.noCache !== true && fp.ok && hasCachedPass(cwd, fp.key, fp.hash);
}

function recordFullTestPass(cwd: string, fp: FullTestFingerprint, exitCode: number): void {
  if (exitCode === ZERO && fp.clean) {
    recordCachedPass(cwd, fp.key, fp.hash);
  }
}

function shortHash(hash: string): string {
  return hash.slice(SHORT_HASH_START, SHORT_HASH_LEN);
}

export {
  cacheDirFor,
  collectRepoSnapshot,
  hasCachedPass,
  isScratchPath,
  recordCachedPass,
} from "./check-cache-store.ts";
export {
  computeBucketFingerprint,
  computeCodeFingerprint,
  computeFullTestFingerprint,
  isCodePath,
  isDocOnlyPath,
  isFullCacheHit,
  recordFullTestPass,
  shortHash,
};
export type { CachePolicy, FingerprintOptions, FullTestFingerprint, StepCacheBucket, StepFingerprint };
export type { RepoSnapshot } from "./check-cache-store.ts";
