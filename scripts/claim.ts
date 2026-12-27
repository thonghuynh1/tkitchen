import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SUCCESS = 0;
const FAILURE = 1;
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
function acquireClaim(cwd: string, options: AcquireOptions): AcquireOutcome {
  const files = normalizeFileList(options.files);
  if (files.length === ZERO) {
    throw new Error("acquire requires at least one file via --files");
  }
  const claim = makeClaimRecord(cwd, options, files);
  const conflicts = findOverlaps(listClaims(cwd, options.nowMs ?? Date.now()), claim.name, files);
  if (conflicts.length > ZERO) {
    return { conflicts, ok: false };
  }
  writeClaimFile(claimsDirFor(cwd), claim);
  return { claim, conflicts: [], ok: true };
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
  const expiresAt = computeExpiry(options.nowMs ?? Date.now(), options.ttlMinutes ?? DEFAULT_TTL_MINUTES);
  const renewed: AgentClaim = { ...existing, expiresAt };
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
function readFlagValue(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  if (index < ZERO) {
    return "";
  }
  return args[index + ONE] ?? "";
}
function parseTtlFlag(args: readonly string[]): number {
  const raw = readFlagValue(args, "--ttl");
  if (raw === "") {
    return DEFAULT_TTL_MINUTES;
  }
  const parsed = Math.trunc(Number(raw));
  if (Number.isNaN(parsed) || parsed <= ZERO) {
    throw new Error(`Invalid --ttl minutes: ${raw}`);
  }
  return parsed;
}
function runListCli(cwd: string): number {
  const claims = listClaims(cwd);
  if (claims.length === ZERO) {
    console.log("No active agent claims.");
    return SUCCESS;
  }
  for (const claim of claims) {
    console.log(`${claim.name} | ${claim.agent} | ${claim.branch} | ${claim.expiresAt} | ${claim.files.join(", ")}`);
  }
  return SUCCESS;
}
function buildAcquireOptions(claimName: string, flags: readonly string[]): AcquireOptions {
  const files = readFlagValue(flags, "--files").split(",");
  const ttlMinutes = parseTtlFlag(flags);
  const agent = readFlagValue(flags, "--agent");
  if (agent === "") {
    return { files, name: claimName, ttlMinutes };
  }
  return { agent, files, name: claimName, ttlMinutes };
}
function runAcquireCli(cwd: string, claimName: string, flags: readonly string[]): number {
  const outcome = acquireClaim(cwd, buildAcquireOptions(claimName, flags));
  if (!outcome.ok || !outcome.claim) {
    for (const conflict of outcome.conflicts) {
      console.error(`CONFLICT ${conflict.existing.name} (${conflict.existing.agent}): ${conflict.files.join(", ")}`);
    }
    return FAILURE;
  }
  console.log(`CLAIMED ${outcome.claim.name} until ${outcome.claim.expiresAt}`);
  return SUCCESS;
}
function runRenewCli(cwd: string, claimName: string, flags: readonly string[]): number {
  const renewed = renewClaim(cwd, { name: claimName, ttlMinutes: parseTtlFlag(flags) });
  console.log(`RENEWED ${renewed.name} until ${renewed.expiresAt}`);
  return SUCCESS;
}
function runReleaseCli(cwd: string, claimName: string): number {
  if (releaseClaim(cwd, claimName)) {
    console.log(`RELEASED ${claimName}`);
    return SUCCESS;
  }
  console.log(`NO_CLAIM ${claimName}`);
  return SUCCESS;
}
function dispatchClaimCommand(cwd: string, command: string, argv: readonly string[]): number {
  const claimName = argv[ONE] ?? "";
  if (claimName === "") {
    throw new Error("Usage: pnpm claim <list|acquire|renew|release> <name> [--files a,b] [--ttl minutes]");
  }
  const flags = argv.slice(TWO);
  const actions: Readonly<Record<string, () => number>> = {
    acquire: () => runAcquireCli(cwd, claimName, flags),
    release: () => runReleaseCli(cwd, claimName),
    renew: () => runRenewCli(cwd, claimName, flags),
  };
  const action = actions[command];
  if (!action) {
    throw new Error(`Unknown claim command: ${command}`);
  }
  return action();
}
function runClaimCli(cwd: string, argv: readonly string[]): number {
  const command = argv[ZERO] ?? "list";
  if (command === "list") {
    return runListCli(cwd);
  }
  return dispatchClaimCommand(cwd, command, argv);
}
if ((process.argv[ONE] ?? "") !== "" && import.meta.url === pathToFileURL(path.resolve(process.argv[ONE] ?? "")).href) {
  try {
    process.exitCode = runClaimCli(process.cwd(), process.argv.slice(TWO));
  } catch (error: unknown) {
    console.error(String(error));
    process.exitCode = FAILURE;
  }
}

export { acquireClaim, claimsDirFor, listClaims, releaseClaim, renewClaim, runClaimCli };
export type { AcquireOptions, AcquireOutcome, AgentClaim, OverlapConflict, RenewOptions };
