import { existsSync, readFileSync } from "node:fs";
import { cleanHeadSha } from "./sim-stamp.ts";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface FreshnessVerdict {
  readonly currentHead: string | null;
  readonly fresh: boolean;
  readonly reason: string;
  readonly recordedSha: string | null;
}

const FIRST = 0;
const ONE = 1;
const TWO = 2;
const SHORT_SHA_LEN = 7;
const SUCCESS = 0;
const FAILURE = 1;
const SHA_KEYS = ["headSha", "commit", "gitSha"] as const;

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(artifactPath: string): Readonly<Record<string, unknown>> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(artifactPath, "utf8"));
    if (isPlainRecord(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function readRecordedSha(parsed: Readonly<Record<string, unknown>>): string | null {
  for (const key of SHA_KEYS) {
    const val = parsed[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val.trim();
    }
  }
  return null;
}

function checkOneInputHash(cwd: string, relPath: string, expected: unknown): string | null {
  if (typeof expected !== "string") {
    return null;
  }
  const filePath = path.resolve(cwd, relPath);
  if (!existsSync(filePath)) {
    return `tracked input missing: ${relPath}`;
  }
  if (sha256File(filePath) !== expected) {
    return `tracked input changed since verification: ${relPath}`;
  }
  return null;
}

function checkInputHashes(cwd: string, parsed: Readonly<Record<string, unknown>>): string | null {
  const hashes = parsed["inputHashes"];
  if (!isPlainRecord(hashes)) {
    return null;
  }
  for (const [relPath, expected] of Object.entries(hashes)) {
    const mismatch = checkOneInputHash(cwd, relPath, expected);
    if (mismatch !== null) {
      return mismatch;
    }
  }
  return null;
}

function staleVerdict(currentHead: string | null, recordedSha: string | null, reason: string): FreshnessVerdict {
  return { currentHead, fresh: false, reason, recordedSha };
}

function headMismatchReason(recordedSha: string, currentHead: string): string {
  const rec = recordedSha.slice(FIRST, SHORT_SHA_LEN);
  const cur = currentHead.slice(FIRST, SHORT_SHA_LEN);
  return `STALE: recorded ${rec} != HEAD ${cur}`;
}

function verifyHeadAndHashes(
  cwd: string,
  parsed: Readonly<Record<string, unknown>>,
  recordedSha: string,
): FreshnessVerdict {
  const currentHead = cleanHeadSha(cwd);
  if (currentHead === null) {
    return staleVerdict(null, recordedSha, "working tree is dirty");
  }
  if (recordedSha !== currentHead) {
    return staleVerdict(currentHead, recordedSha, headMismatchReason(recordedSha, currentHead));
  }
  const hashMismatch = checkInputHashes(cwd, parsed);
  if (hashMismatch !== null) {
    return staleVerdict(currentHead, recordedSha, `STALE: ${hashMismatch}`);
  }
  return { currentHead, fresh: true, reason: "fresh", recordedSha };
}

function checkArtifactFreshness(cwd: string, artifactPath: string): FreshnessVerdict {
  if (!existsSync(artifactPath)) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact missing");
  }
  const parsed = parseJsonObject(artifactPath);
  if (parsed === null) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact is not a valid JSON object");
  }
  const recordedSha = readRecordedSha(parsed);
  if (recordedSha === null) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact missing headSha");
  }
  return verifyHeadAndHashes(cwd, parsed, recordedSha);
}

function runFreshnessCli(cwd: string, argv: readonly string[]): number {
  const artifactArg = argv[FIRST] ?? "";
  if (artifactArg === "") {
    console.error("Usage: node scripts/artifact-freshness.ts <artifact.json>");
    return FAILURE;
  }
  const verdict = checkArtifactFreshness(cwd, path.resolve(cwd, artifactArg));
  if (!verdict.fresh) {
    console.error(verdict.reason);
    return FAILURE;
  }
  console.log(`FRESH ${artifactArg} (${verdict.recordedSha ?? ""})`);
  return SUCCESS;
}

if ((process.argv[ONE] ?? "") !== "" && import.meta.url === pathToFileURL(path.resolve(process.argv[ONE] ?? "")).href) {
  process.exitCode = runFreshnessCli(process.cwd(), process.argv.slice(TWO));
}

export { checkArtifactFreshness, runFreshnessCli };
export type { FreshnessVerdict };
