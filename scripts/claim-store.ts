import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";
import { spawnSync } from "node:child_process";

interface AgentClaim {
  readonly agent: string;
  readonly branch: string;
  readonly expiresAt: string;
  readonly files: readonly string[];
  readonly name: string;
  readonly worktree: string;
}
interface OverlapConflict {
  readonly existing: AgentClaim;
  readonly files: readonly string[];
}
interface AcquireOptions {
  readonly agent?: string;
  readonly files: readonly string[];
  readonly name: string;
  readonly nowMs?: number;
  readonly ttlMinutes?: number;
  readonly worktreeMode?: "exclusive" | "shared";
}
interface RenewOptions {
  readonly name: string;
  readonly nowMs?: number;
  readonly ttlMinutes?: number;
}
interface AcquireOutcome {
  readonly claim?: AgentClaim;
  readonly conflicts: readonly OverlapConflict[];
  readonly ok: boolean;
  readonly worktreeConflicts: readonly AgentClaim[];
}

const ZERO = 0;
const TWO = 2;
const SUCCESS = 0;
const DEFAULT_TTL_MINUTES = 120;
const MS_PER_MINUTE = 60_000;
const CLAIMS_DIR_NAME = "agent-claims";
const JSON_SUFFIX = ".json";
const STRING_FIELDS = ["agent", "branch", "expiresAt", "name", "worktree"] as const;

function runGit(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const outcome = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: outcome.status === SUCCESS, stdout: outcome.stdout.trim() };
}
function normalizeFileList(files: readonly string[]): readonly string[] {
  const cleaned = files
    .map((item) => item.trim().replaceAll("\\", "/").replace(/^\.\//u, ""))
    .filter((item) => item !== "");
  return [...new Set(cleaned)].toSorted((left, right) => left.localeCompare(right));
}
function safeClaimName(rawName: string): string {
  const cleaned = rawName.trim().replaceAll(/[^a-zA-Z0-9._-]/gu, "_");
  if (cleaned === "" || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid claim name: ${rawName}`);
  }
  return cleaned;
}
function claimsDirFor(cwd: string): string {
  const common = runGit(cwd, ["rev-parse", "--git-common-dir"]);
  if (common.ok && common.stdout !== "") {
    return path.resolve(cwd, common.stdout, CLAIMS_DIR_NAME);
  }
  return path.resolve(cwd, ".git", CLAIMS_DIR_NAME);
}
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry): entry is string => typeof entry === "string");
}
function parseClaim(raw: string): AgentClaim | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !STRING_FIELDS.every((field) => typeof parsed[field] === "string")) {
      return null;
    }
    if (!isStringArray(parsed["files"])) {
      return null;
    }
    return {
      agent: String(parsed["agent"]),
      branch: String(parsed["branch"]),
      expiresAt: String(parsed["expiresAt"]),
      files: normalizeFileList(parsed["files"]),
      name: String(parsed["name"]),
      worktree: String(parsed["worktree"]),
    };
  } catch {
    return null;
  }
}
function readActiveClaim(filePath: string, nowMs: number): AgentClaim | null {
  const claim = parseClaim(readFileSync(filePath, "utf8"));
  if (claim === null) {
    return null;
  }
  const expiresMs = Date.parse(claim.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
    return null;
  }
  return claim;
}
function listClaims(cwd: string, nowMs: number = Date.now()): readonly AgentClaim[] {
  const dir = claimsDirFor(cwd);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(JSON_SUFFIX))
    .map((entry) => readActiveClaim(path.join(dir, entry), nowMs))
    .filter((claim): claim is AgentClaim => claim !== null)
    .toSorted((left, right) => left.name.localeCompare(right.name));
}
function normalizeWorktreeKey(worktree: string): string {
  const normalized = worktree.replaceAll("\\", "/");
  if (process.platform === "win32") {
    return normalized.toLowerCase();
  }
  return normalized;
}
function findWorktreeConflicts(
  existing: readonly AgentClaim[],
  claim: AgentClaim,
  mode: "exclusive" | "shared",
): readonly AgentClaim[] {
  if (mode === "shared") {
    return [];
  }
  const key = normalizeWorktreeKey(claim.worktree);
  return existing.filter((entry) => entry.name !== claim.name && normalizeWorktreeKey(entry.worktree) === key);
}
function findOverlaps(
  existing: readonly AgentClaim[],
  claimName: string,
  files: readonly string[],
): readonly OverlapConflict[] {
  const wanted = new Set(files);
  return existing
    .filter((claim) => claim.name !== claimName)
    .map((claim): OverlapConflict => ({ existing: claim, files: claim.files.filter((entry) => wanted.has(entry)) }))
    .filter((conflict) => conflict.files.length > ZERO);
}
function currentBranch(cwd: string): string {
  const branch = runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch.ok && branch.stdout !== "") {
    return branch.stdout;
  }
  return "detached";
}
function resolveAgentName(explicit?: string): string {
  const candidates = [explicit, env["TSTACK_AGENT"], env["USER"], env["USERNAME"]];
  return candidates.find((value): value is string => typeof value === "string" && value !== "") ?? "agent";
}
function computeExpiry(nowMs: number, ttlMinutes: number): string {
  return new Date(nowMs + ttlMinutes * MS_PER_MINUTE).toISOString();
}
function writeClaimFile(dir: string, claim: AgentClaim): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${claim.name}${JSON_SUFFIX}`), `${JSON.stringify(claim, null, TWO)}\n`, "utf8");
}
function makeClaimRecord(cwd: string, options: AcquireOptions, files: readonly string[]): AgentClaim {
  const nowMs = options.nowMs ?? Date.now();
  return {
    agent: resolveAgentName(options.agent),
    branch: currentBranch(cwd),
    expiresAt: computeExpiry(nowMs, options.ttlMinutes ?? DEFAULT_TTL_MINUTES),
    files,
    name: safeClaimName(options.name),
    worktree: path.resolve(cwd).replaceAll("\\", "/"),
  };
}
function checkAcquireConflicts(
  cwd: string,
  claim: AgentClaim,
  options: AcquireOptions,
): { readonly conflicts: readonly OverlapConflict[]; readonly worktreeConflicts: readonly AgentClaim[] } {
  const existing = listClaims(cwd, options.nowMs ?? Date.now());
  return {
    conflicts: findOverlaps(existing, claim.name, claim.files),
    worktreeConflicts: findWorktreeConflicts(existing, claim, options.worktreeMode ?? "exclusive"),
  };
}
function acquireClaim(cwd: string, options: AcquireOptions): AcquireOutcome {
  const files = normalizeFileList(options.files);
  if (files.length === ZERO) {
    throw new Error("acquire requires at least one file via --files");
  }
  const claim = makeClaimRecord(cwd, options, files);
  const { conflicts, worktreeConflicts } = checkAcquireConflicts(cwd, claim, options);
  if (conflicts.length > ZERO || worktreeConflicts.length > ZERO) {
    return { conflicts, ok: false, worktreeConflicts };
  }
  writeClaimFile(claimsDirFor(cwd), claim);
  return { claim, conflicts: [], ok: true, worktreeConflicts: [] };
}
function readClaimOrThrow(filePath: string, name: string): AgentClaim {
  if (!existsSync(filePath)) {
    throw new Error(`No claim found for ${name}`);
  }
  const existing = parseClaim(readFileSync(filePath, "utf8"));
  if (existing === null) {
    throw new Error(`Corrupt claim file for ${name}`);
  }
  return existing;
}
function renewClaim(cwd: string, options: RenewOptions): AgentClaim {
  const name = safeClaimName(options.name);
  const existing = readClaimOrThrow(path.join(claimsDirFor(cwd), `${name}${JSON_SUFFIX}`), name);
  const renewed: AgentClaim = {
    ...existing,
    expiresAt: computeExpiry(options.nowMs ?? Date.now(), options.ttlMinutes ?? DEFAULT_TTL_MINUTES),
  };
  writeClaimFile(claimsDirFor(cwd), renewed);
  return renewed;
}
function releaseClaim(cwd: string, claimName: string): boolean {
  const filePath = path.join(claimsDirFor(cwd), `${safeClaimName(claimName)}${JSON_SUFFIX}`);
  if (!existsSync(filePath)) {
    return false;
  }
  rmSync(filePath, { force: true });
  return true;
}

export { DEFAULT_TTL_MINUTES, acquireClaim, claimsDirFor, listClaims, releaseClaim, renewClaim };
export type { AcquireOptions, AcquireOutcome, AgentClaim, OverlapConflict, RenewOptions };
