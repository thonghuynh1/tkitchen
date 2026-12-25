import {
  cleanHeadSha,
  collectChangedFiles,
  defaultBaseRef,
  isAncestorOfHead,
  readTestChangedStamp,
  readTestStamp,
  writeTestChangedStamp,
  writeTestStamp,
} from "./sim-stamp.ts";
import type { ChangedFile } from "./sim-stamp.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

interface TestPlan {
  readonly files: readonly string[];
  readonly kind: "full" | "none" | "related";
  readonly reasons: readonly string[];
}

const ESCALATION_FILES: ReadonlySet<string> = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "src/tsconfig.json",
  "vitest.config.ts",
  "scripts/check.ts",
  "scripts/dst.ts",
  "scripts/resource-budget.ts",
  "scripts/sim-changed.ts",
  "scripts/sim-stamp.ts",
  "scripts/test-changed.ts",
]);
const ESCALATION_PREFIXES = ["fixtures/", "modules/testing/"] as const;
const IGNORED_PREFIXES = [".scratch/", ".verification-evidence/", "docs/"] as const;
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const SHORT_SHA_START = 0;
const SHORT_SHA_LENGTH = 7;
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;
const ENTRY_ARG_INDEX = 1;
const ARGV_START = 2;
const NEXT_OFFSET = 1;
const FULL_FLAG = "--full";
const SEPARATOR = "--";
const DELETED = "D";
const RENAMED = "R";

function normalizePath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function isEscalation(normalized: string): boolean {
  return ESCALATION_FILES.has(normalized) || ESCALATION_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function isIgnored(normalized: string): boolean {
  return IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix)) || !CODE_FILE.test(normalized);
}

function classifyChangedFile(file: ChangedFile): {
  readonly bucket: "full" | "ignored" | "related";
  readonly value: string;
} {
  const normalized = normalizePath(file.path);
  if (isEscalation(normalized)) {
    return { bucket: "full", value: `config:${normalized}` };
  }
  if (isIgnored(normalized)) {
    return { bucket: "ignored", value: normalized };
  }
  if (file.status === DELETED || file.status.startsWith(RENAMED)) {
    return { bucket: "full", value: `structural:${normalized}` };
  }
  return { bucket: "related", value: normalized };
}

function planChangedTests(files: readonly ChangedFile[]): TestPlan {
  const entries = files.map((file) => classifyChangedFile(file));
  const reasons = [...new Set(entries.filter((entry) => entry.bucket === "full").map((entry) => entry.value))];
  if (reasons.length > NONE) {
    return { files: [], kind: "full", reasons };
  }
  const related = [...new Set(entries.filter((entry) => entry.bucket === "related").map((entry) => entry.value))];
  if (related.length > NONE) {
    return { files: related, kind: "related", reasons: [] };
  }
  return { files: [], kind: "none", reasons: [] };
}

function runVitest(cwd: string, args: readonly string[]): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const run = spawnSync(process.execPath, [vitestEntry, ...args], { cwd, stdio: "inherit" });
  return run.status ?? FAILURE;
}

function stampHead(cwd: string, includeFull: boolean): void {
  const head = cleanHeadSha(cwd);
  if (head === null) {
    return;
  }
  writeTestChangedStamp(cwd, head);
  if (includeFull) {
    writeTestStamp(cwd, head);
  }
}

function cachedTestHead(cwd: string): string | null {
  const head = cleanHeadSha(cwd);
  if (head === null) {
    return null;
  }
  if (readTestStamp(cwd) === head || readTestChangedStamp(cwd) === head) {
    return head;
  }
  return null;
}

function resolveBaseRef(cwd: string): string {
  const stamp = readTestStamp(cwd);
  if (stamp !== null && isAncestorOfHead(cwd, stamp)) {
    return stamp;
  }
  return defaultBaseRef(cwd);
}

function runRelatedTests(cwd: string, files: readonly string[]): number {
  const code = runVitest(cwd, ["related", "--run", "--passWithNoTests", ...files]);
  if (code === SUCCESS) {
    stampHead(cwd, false);
  }
  return code;
}

function runFullTests(cwd: string, reasons: readonly string[], passthrough: readonly string[] = []): number {
  if (reasons.length > NONE) {
    console.log(`tests: full run (${reasons.join(", ")})`);
  }
  const code = runVitest(cwd, ["run", ...passthrough]);
  if (code === SUCCESS) {
    stampHead(cwd, true);
  }
  return code;
}

function executeTestPlan(cwd: string, plan: TestPlan, passthrough: readonly string[]): number {
  if (plan.kind === "none") {
    console.log("tests: no code changes, skipping");
    stampHead(cwd, false);
    return SUCCESS;
  }
  if (plan.kind === "related") {
    return runRelatedTests(cwd, plan.files);
  }
  return runFullTests(cwd, plan.reasons, passthrough);
}

function parseCliArgs(argv: readonly string[]): {
  readonly forceFull: boolean;
  readonly passthrough: readonly string[];
} {
  const sepIndex = argv.indexOf(SEPARATOR);
  if (sepIndex >= NONE) {
    return {
      forceFull: argv.slice(NONE, sepIndex).includes(FULL_FLAG),
      passthrough: argv.slice(sepIndex + NEXT_OFFSET),
    };
  }
  return { forceFull: argv.includes(FULL_FLAG), passthrough: [] };
}

function runChangedTests(cwd: string, argv: readonly string[] = []): number {
  const { forceFull, passthrough } = parseCliArgs(argv);
  if (forceFull) {
    return runFullTests(cwd, [], passthrough);
  }
  const cached = cachedTestHead(cwd);
  if (cached !== null) {
    console.log(`tests: PASS (cached for ${cached.slice(SHORT_SHA_START, SHORT_SHA_LENGTH)})`);
    return SUCCESS;
  }
  const files = collectChangedFiles(cwd, resolveBaseRef(cwd));
  const plan = planChangedTests(files);
  return executeTestPlan(cwd, plan, passthrough);
}

function isMainModule(): boolean {
  const entry = process.argv[ENTRY_ARG_INDEX] ?? "";
  return entry !== "" && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  process.exitCode = runChangedTests(process.cwd(), process.argv.slice(ARGV_START));
}

export { planChangedTests, runChangedTests };
export type { TestPlan };
