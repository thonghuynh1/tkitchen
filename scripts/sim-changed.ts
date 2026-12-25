import {
  cleanHeadSha,
  collectChangedFiles,
  defaultBaseRef,
  isAncestorOfHead,
  readSimChangedStamp,
  readSimStamp,
  writeSimChangedStamp,
  writeSimStamp,
} from "./sim-stamp.ts";
import type { ChangedFile } from "./sim-stamp.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

interface SimChangedConfig {
  readonly escalationFiles: readonly string[];
  readonly escalationPrefixes: readonly string[];
  readonly vitestArgs: readonly string[];
}

type SimPlan =
  | { readonly ignored: readonly string[]; readonly kind: "none" }
  | { readonly files: readonly string[]; readonly ignored: readonly string[]; readonly kind: "related" }
  | { readonly ignored: readonly string[]; readonly kind: "full"; readonly reasons: readonly string[] };

interface RunSimOptions {
  readonly baseRef?: string;
  readonly config?: SimChangedConfig;
  readonly forceFull?: boolean;
}

interface ClassifiedFile {
  readonly bucket: "ignored" | "reason" | "related";
  readonly value: string;
}

const DEFAULT_SIM_CHANGED_CONFIG: SimChangedConfig = {
  escalationFiles: [
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "src/tsconfig.json",
    "vitest.config.ts",
    "vitest.sim.config.ts",
    "hegel.toml",
    "scripts/dst.ts",
    "scripts/resource-budget.ts",
    "scripts/sim-changed.ts",
    "scripts/sim-stamp.ts",
    "scripts/pre-push-sim.ts",
  ],
  escalationPrefixes: ["sim/dst/", "sim/world/", "sim/runner/"],
  vitestArgs: ["--config", "vitest.sim.config.ts"],
};

const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const IGNORED_PREFIXES = [".scratch/", ".verification-evidence/", "docs/"] as const;
const SHORT_SHA_START = 0;
const SHORT_SHA_LENGTH = 7;
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;
const THIRD = 2;
const ENTRY_ARG_INDEX = 1;
const NEXT_OFFSET = 1;
const FULL_FLAG = "--full";
const BASE_FLAG = "--base";
const DELETED = "D";
const RENAMED = "R";

function normalizePath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function unique(items: readonly string[]): readonly string[] {
  return [...new Set(items)];
}

function isIgnoredPath(normalized: string): boolean {
  return IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix)) || !CODE_FILE.test(normalized);
}

function configEscalationReason(normalized: string, config: SimChangedConfig): string | null {
  if (config.escalationFiles.includes(normalized)) {
    return `config:${normalized}`;
  }
  if (config.escalationPrefixes.some((prefix) => normalized.startsWith(prefix))) {
    return `prefix:${normalized}`;
  }
  return null;
}

function codeChangeEscalationReason(file: ChangedFile, normalized: string): string | null {
  if (file.status === DELETED) {
    return `deleted:${normalized}`;
  }
  if (file.status.startsWith(RENAMED)) {
    return `renamed:${normalized}`;
  }
  return null;
}

function classifyFile(file: ChangedFile, config: SimChangedConfig): ClassifiedFile {
  const normalized = normalizePath(file.path);
  const configReason = configEscalationReason(normalized, config);
  if (configReason !== null) {
    return { bucket: "reason", value: configReason };
  }
  if (isIgnoredPath(normalized)) {
    return { bucket: "ignored", value: normalized };
  }
  const changeReason = codeChangeEscalationReason(file, normalized);
  if (changeReason !== null) {
    return { bucket: "reason", value: changeReason };
  }
  return { bucket: "related", value: normalized };
}

function valuesFor(entries: readonly ClassifiedFile[], bucket: ClassifiedFile["bucket"]): readonly string[] {
  return unique(entries.filter((entry) => entry.bucket === bucket).map((entry) => entry.value));
}

function planSimRun(files: readonly ChangedFile[], config: SimChangedConfig): SimPlan {
  const entries = files.map((file) => classifyFile(file, config));
  const reasons = valuesFor(entries, "reason");
  const ignored = valuesFor(entries, "ignored");
  if (reasons.length > NONE) {
    return { ignored, kind: "full", reasons };
  }
  const related = valuesFor(entries, "related");
  if (related.length > NONE) {
    return { files: related, ignored, kind: "related" };
  }
  return { ignored, kind: "none" };
}

function runVitest(cwd: string, args: readonly string[]): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const run = spawnSync(process.execPath, [vitestEntry, ...args], { cwd, stdio: "inherit" });
  return run.status ?? FAILURE;
}

function stampHeadIfClean(cwd: string, includeFull: boolean): void {
  const head = cleanHeadSha(cwd);
  if (head === null) {
    return;
  }
  writeSimChangedStamp(cwd, head);
  if (includeFull) {
    writeSimStamp(cwd, head);
  }
}

function runFullSim(cwd: string, config: SimChangedConfig): number {
  const status = runVitest(cwd, ["run", ...config.vitestArgs]);
  if (status === SUCCESS) {
    stampHeadIfClean(cwd, true);
  }
  return status;
}

function runRelatedSim(cwd: string, files: readonly string[], config: SimChangedConfig): number {
  const status = runVitest(cwd, ["related", "--run", "--passWithNoTests", ...config.vitestArgs, ...files]);
  if (status === SUCCESS) {
    stampHeadIfClean(cwd, false);
  }
  return status;
}

function executePlan(cwd: string, plan: SimPlan, config: SimChangedConfig): number {
  if (plan.kind === "none") {
    console.log("sim: no code changes, skipping");
    stampHeadIfClean(cwd, false);
    return SUCCESS;
  }
  if (plan.kind === "related") {
    return runRelatedSim(cwd, plan.files, config);
  }
  console.log(`sim: full run (${plan.reasons.join(", ")})`);
  return runFullSim(cwd, config);
}

function hasCachedSimPass(cwd: string): string | null {
  const head = cleanHeadSha(cwd);
  if (head === null) {
    return null;
  }
  if (readSimStamp(cwd) === head || readSimChangedStamp(cwd) === head) {
    return head;
  }
  return null;
}

function resolveBaseRef(cwd: string, explicitBase: string): string {
  if (explicitBase !== "") {
    return explicitBase;
  }
  const stamp = readSimStamp(cwd);
  if (stamp !== null && isAncestorOfHead(cwd, stamp)) {
    return stamp;
  }
  return defaultBaseRef(cwd);
}

function runScopedSim(cwd: string, baseRef: string, config: SimChangedConfig): number {
  const cachedHead = hasCachedSimPass(cwd);
  if (cachedHead !== null) {
    console.log(`sim: PASS (cached for ${cachedHead.slice(SHORT_SHA_START, SHORT_SHA_LENGTH)})`);
    return SUCCESS;
  }
  const resolvedBase = resolveBaseRef(cwd, baseRef);
  return executePlan(cwd, planSimRun(collectChangedFiles(cwd, resolvedBase), config), config);
}

function runSimChanged(cwd: string, options: RunSimOptions = {}): number {
  const config = options.config ?? DEFAULT_SIM_CHANGED_CONFIG;
  if (options.forceFull === true) {
    return runFullSim(cwd, config);
  }
  return runScopedSim(cwd, options.baseRef ?? "", config);
}

function readBaseArg(argv: readonly string[]): string {
  const baseIndex = argv.indexOf(BASE_FLAG);
  if (baseIndex < NONE) {
    return "";
  }
  return argv[baseIndex + NEXT_OFFSET] ?? "";
}

function parseCliArgs(argv: readonly string[]): RunSimOptions {
  const forceFull = argv.includes(FULL_FLAG);
  const baseRef = readBaseArg(argv);
  if (baseRef !== "") {
    return { baseRef, forceFull };
  }
  return { forceFull };
}

function isMainModule(): boolean {
  const entry = process.argv[ENTRY_ARG_INDEX] ?? "";
  return entry !== "" && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  process.exitCode = runSimChanged(process.cwd(), parseCliArgs(process.argv.slice(THIRD)));
}

export { DEFAULT_SIM_CHANGED_CONFIG, planSimRun, runSimChanged };
export { defaultBaseRef, readSimChangedStamp, readSimStamp, writeSimChangedStamp, writeSimStamp } from "./sim-stamp.ts";
export type { ChangedFile } from "./sim-stamp.ts";
export type { RunSimOptions, SimChangedConfig, SimPlan };
