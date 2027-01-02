import { computeCodeFingerprint, shortHash } from "./check-cache.ts";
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

function readStringField(parsed: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = parsed[key];
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return null;
}

function readRecordedSha(parsed: Readonly<Record<string, unknown>>): string | null {
  for (const key of SHA_KEYS) {
    const val = readStringField(parsed, key);
    if (val !== null) {
      return val;
    }
  }
  return null;
}

function checkOneInputHash(cwd: string, relPath: string, expected: unknown): string | null {
  if (typeof expected !== "string") {
    return null;
  }
  const inputPath = path.resolve(cwd, relPath);
  if (!existsSync(inputPath)) {
    return `tracked input missing: ${relPath}`;
  }
  if (sha256File(inputPath) !== expected) {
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

function finalizeFreshness(
  cwd: string,
  parsed: Readonly<Record<string, unknown>>,
  meta: { readonly currentHead: string | null; readonly recordedSha: string },
): FreshnessVerdict {
  const hashMismatch = checkInputHashes(cwd, parsed);
  if (hashMismatch !== null) {
    return staleVerdict(meta.currentHead, meta.recordedSha, `STALE: ${hashMismatch}`);
  }
  return { currentHead: meta.currentHead, fresh: true, reason: "fresh", recordedSha: meta.recordedSha };
}

function verifyCodeHashArtifact(
  cwd: string,
  parsed: Readonly<Record<string, unknown>>,
  recordedCodeHash: string,
): FreshnessVerdict {
  const current = computeCodeFingerprint(cwd, { extraCodeFiles: ["GLOSSARY.md"] });
  const currentHead = cleanHeadSha(cwd);
  const recordedSha = readRecordedSha(parsed) ?? recordedCodeHash;
  if (!current.clean) {
    return staleVerdict(currentHead, recordedSha, "code working tree is dirty");
  }
  if (recordedCodeHash !== current.hash) {
    return staleVerdict(
      currentHead,
      recordedSha,
      `STALE: codeHash ${shortHash(recordedCodeHash)} != current ${shortHash(current.hash)}`,
    );
  }
  return finalizeFreshness(cwd, parsed, { currentHead, recordedSha });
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
  return finalizeFreshness(cwd, parsed, { currentHead, recordedSha });
}

function verifyParsedArtifact(cwd: string, parsed: Readonly<Record<string, unknown>>): FreshnessVerdict {
  const recordedCodeHash = readStringField(parsed, "codeHash");
  if (recordedCodeHash !== null) {
    return verifyCodeHashArtifact(cwd, parsed, recordedCodeHash);
  }
  const recordedSha = readRecordedSha(parsed);
  if (recordedSha === null) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact missing headSha");
  }
  return verifyHeadAndHashes(cwd, parsed, recordedSha);
}

function checkArtifactFreshness(cwd: string, artifactPath: string): FreshnessVerdict {
  if (!existsSync(artifactPath)) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact missing");
  }
  const parsed = parseJsonObject(artifactPath);
  if (parsed === null) {
    return staleVerdict(cleanHeadSha(cwd), null, "artifact is not a valid JSON object");
  }
  return verifyParsedArtifact(cwd, parsed);
}

function freshnessLabel(verdict: FreshnessVerdict): "fresh" | "stale" {
  if (verdict.fresh) {
    return "fresh";
  }
  return "stale";
}

function assertFreshControl(label: string, verdict: FreshnessVerdict, expected: "fresh" | "stale"): void {
  const actual = freshnessLabel(verdict);
  if (actual !== expected) {
    throw new Error(`artifact-freshness self-test failed: ${label} (got ${actual}: ${verdict.reason})`);
  }
}

function selfTestArtifactFreshness(cwd: string): void {
  const head = cleanHeadSha(cwd) ?? "0000000000000000000000000000000000000000";
  const currentCode = computeCodeFingerprint(cwd, { extraCodeFiles: ["GLOSSARY.md"] });
  assertFreshControl("missing headSha rejected", verifyParsedArtifact(cwd, {}), "stale");
  assertFreshControl("wrong headSha rejected", verifyParsedArtifact(cwd, { headSha: "deadbeef" }), "stale");
  assertFreshControl(
    "wrong codeHash rejected",
    verifyParsedArtifact(cwd, { codeHash: "deadbeef", headSha: head }),
    "stale",
  );
  assertFreshControl(
    "missing tracked input rejected",
    verifyParsedArtifact(cwd, { headSha: head, inputHashes: { "nonexistent-self-test-file.txt": "00" } }),
    "stale",
  );
  assertFreshControl(
    "missing artifact file rejected",
    checkArtifactFreshness(cwd, path.join(cwd, "no-such-self-test.json")),
    "stale",
  );
  if (currentCode.clean) {
    assertFreshControl(
      "matching codeHash accepted",
      verifyParsedArtifact(cwd, { codeHash: currentCode.hash, headSha: head }),
      "fresh",
    );
  }
}

function checkSingleArtifact(cwd: string, artifactArg: string): number {
  const verdict = checkArtifactFreshness(cwd, path.resolve(cwd, artifactArg));
  if (!verdict.fresh) {
    console.error(verdict.reason);
    return FAILURE;
  }
  console.log(`FRESH ${artifactArg} (${verdict.recordedSha ?? ""})`);
  return SUCCESS;
}

function runFreshnessCli(cwd: string, argv: readonly string[]): number {
  if (argv.includes("--self-test")) {
    selfTestArtifactFreshness(cwd);
    console.log("artifact-freshness: self-test PASS");
    return SUCCESS;
  }
  const artifactArg = argv[FIRST] ?? "";
  if (artifactArg === "") {
    console.error("Usage: node scripts/artifact-freshness.ts [--self-test | <artifact.json>]");
    return FAILURE;
  }
  return checkSingleArtifact(cwd, artifactArg);
}

if ((process.argv[ONE] ?? "") !== "" && import.meta.url === pathToFileURL(path.resolve(process.argv[ONE] ?? "")).href) {
  process.exitCode = runFreshnessCli(process.cwd(), process.argv.slice(TWO));
}

export { checkArtifactFreshness, runFreshnessCli, selfTestArtifactFreshness };
export type { FreshnessVerdict };
