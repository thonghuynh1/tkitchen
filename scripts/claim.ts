import type { AcquireOptions, AcquireOutcome } from "./claim-store.ts";
import { DEFAULT_TTL_MINUTES, acquireClaim, listClaims, releaseClaim, renewClaim } from "./claim-store.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SUCCESS = 0;
const FAILURE = 1;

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
function resolveWorktreeMode(flags: readonly string[]): "exclusive" | "shared" {
  if (flags.includes("--shared-worktree")) {
    return "shared";
  }
  return "exclusive";
}
function buildAcquireOptions(claimName: string, flags: readonly string[]): AcquireOptions {
  const base: AcquireOptions = {
    files: readFlagValue(flags, "--files").split(","),
    name: claimName,
    ttlMinutes: parseTtlFlag(flags),
    worktreeMode: resolveWorktreeMode(flags),
  };
  const agent = readFlagValue(flags, "--agent");
  if (agent === "") {
    return base;
  }
  return { ...base, agent };
}
function logAcquireConflicts(outcome: AcquireOutcome): void {
  for (const conflict of outcome.conflicts) {
    console.error(`CONFLICT ${conflict.existing.name} (${conflict.existing.agent}): ${conflict.files.join(", ")}`);
  }
  for (const holder of outcome.worktreeConflicts) {
    console.error(`WORKTREE_CONFLICT ${holder.name} (${holder.agent}): ${holder.worktree}`);
  }
}
function runAcquireCli(cwd: string, claimName: string, flags: readonly string[]): number {
  const outcome = acquireClaim(cwd, buildAcquireOptions(claimName, flags));
  if (!outcome.ok || !outcome.claim) {
    logAcquireConflicts(outcome);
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

export { acquireClaim, claimsDirFor, listClaims, releaseClaim, renewClaim } from "./claim-store.ts";
export { runClaimCli };
export type { AcquireOptions, AcquireOutcome, AgentClaim, OverlapConflict, RenewOptions } from "./claim-store.ts";
