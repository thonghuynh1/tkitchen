import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

interface ChangedFile {
  readonly path: string;
  readonly status: string;
}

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
    "scripts/sim-changed.ts",
    "scripts/pre-push-sim.ts",
  ],
  escalationPrefixes: ["sim/dst/", "sim/world/", "sim/runner/"],
  vitestArgs: ["--config", "vitest.sim.config.ts"],
};

const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const STAMP_SEGMENTS = ["node_modules", ".cache", "sim-pass-sha"] as const;
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;
const FIRST = 0;
const SECOND = 1;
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

function escalationReason(file: ChangedFile, config: SimChangedConfig): string | null {
  const normalized = normalizePath(file.path);
  if (file.status === DELETED) {
    return `deleted:${normalized}`;
  }
  if (file.status.startsWith(RENAMED)) {
    return `renamed:${normalized}`;
  }
  if (config.escalationFiles.includes(normalized)) {
    return `config:${normalized}`;
  }
  if (config.escalationPrefixes.some((prefix) => normalized.startsWith(prefix))) {
    return `prefix:${normalized}`;
  }
  return null;
}

function classifyFile(file: ChangedFile, config: SimChangedConfig): ClassifiedFile {
  const normalized = normalizePath(file.path);
  const reason = escalationReason(file, config);
  if (reason !== null) {
    return { bucket: "reason", value: reason };
  }
  if (CODE_FILE.test(normalized)) {
    return { bucket: "related", value: normalized };
  }
  return { bucket: "ignored", value: normalized };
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

function stampPath(cwd: string): string {
  return path.join(cwd, ...STAMP_SEGMENTS);
}

function readSimStamp(cwd: string): string | null {
  const file = stampPath(cwd);
  if (!existsSync(file)) {
    return null;
  }
  const sha = readFileSync(file, "utf8").trim();
  if (sha === "") {
    return null;
  }
  return sha;
}

function writeSimStamp(cwd: string, sha: string): void {
  const file = stampPath(cwd);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${sha.trim()}\n`, "utf8");
}

function runGit(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: run.status === SUCCESS, stdout: run.stdout.trim() };
}

function refExists(cwd: string, ref: string): boolean {
  return runGit(cwd, ["rev-parse", "--verify", "--quiet", ref]).ok;
}

function originHeadRef(cwd: string): string | null {
  const originHead = runGit(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead.ok && originHead.stdout !== "" && refExists(cwd, originHead.stdout)) {
    return originHead.stdout;
  }
  return null;
}

function defaultBaseRef(cwd: string): string {
  const head = originHeadRef(cwd);
  if (head !== null) {
    return head;
  }
  if (refExists(cwd, "origin/main")) {
    return "origin/main";
  }
  if (refExists(cwd, "main")) {
    return "main";
  }
  return "HEAD";
}

function toChangedFile(status: string, firstPath: string, secondPath: string): ChangedFile | null {
  if (status === "" || firstPath === "") {
    return null;
  }
  if (status.startsWith(RENAMED) && secondPath !== "") {
    return { path: secondPath, status: RENAMED };
  }
  return { path: firstPath, status };
}

function parseNameStatusLine(line: string): ChangedFile | null {
  const trimmed = line.trim();
  if (trimmed === "") {
    return null;
  }
  const parts = trimmed.split("\t");
  return toChangedFile(parts[FIRST] ?? "", parts[SECOND] ?? "", parts[THIRD] ?? "");
}

function parseNameStatusOutput(output: string): readonly ChangedFile[] {
  return output
    .split(/\r?\n/u)
    .map((line) => parseNameStatusLine(line))
    .filter((entry): entry is ChangedFile => entry !== null);
}

function untrackedFiles(cwd: string): readonly ChangedFile[] {
  const listed = runGit(cwd, ["ls-files", "--others", "--exclude-standard"]);
  if (!listed.ok || listed.stdout === "") {
    return [];
  }
  return listed.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((filePath) => ({ path: filePath, status: "A" }));
}

function committedChanges(cwd: string, baseRef: string): readonly ChangedFile[] {
  if (baseRef === "HEAD") {
    return [];
  }
  return parseNameStatusOutput(runGit(cwd, ["diff", "--name-status", `${baseRef}...HEAD`]).stdout);
}

function collectChangedFiles(cwd: string, baseRef: string): readonly ChangedFile[] {
  const staged = parseNameStatusOutput(runGit(cwd, ["diff", "--cached", "--name-status"]).stdout);
  const unstaged = parseNameStatusOutput(runGit(cwd, ["diff", "--name-status"]).stdout);
  return [...committedChanges(cwd, baseRef), ...staged, ...unstaged, ...untrackedFiles(cwd)];
}

function runVitest(cwd: string, args: readonly string[]): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const run = spawnSync(process.execPath, [vitestEntry, ...args], { cwd, stdio: "inherit" });
  return run.status ?? FAILURE;
}

function stampHeadIfClean(cwd: string): void {
  const status = runGit(cwd, ["status", "--porcelain"]);
  if (!status.ok || status.stdout !== "") {
    return;
  }
  const head = runGit(cwd, ["rev-parse", "HEAD"]);
  if (head.ok && head.stdout !== "") {
    writeSimStamp(cwd, head.stdout);
  }
}

function runFullSim(cwd: string, config: SimChangedConfig): number {
  const status = runVitest(cwd, ["run", ...config.vitestArgs]);
  if (status === SUCCESS) {
    stampHeadIfClean(cwd);
  }
  return status;
}

function executePlan(cwd: string, plan: SimPlan, config: SimChangedConfig): number {
  if (plan.kind === "none") {
    console.log("sim: no code changes, skipping");
    return SUCCESS;
  }
  if (plan.kind === "related") {
    return runVitest(cwd, ["related", "--run", "--passWithNoTests", ...config.vitestArgs, ...plan.files]);
  }
  console.log(`sim: full run (${plan.reasons.join(", ")})`);
  return runFullSim(cwd, config);
}

function runSimChanged(cwd: string, options: RunSimOptions = {}): number {
  const config = options.config ?? DEFAULT_SIM_CHANGED_CONFIG;
  if (options.forceFull === true) {
    return runFullSim(cwd, config);
  }
  const baseRef = options.baseRef ?? defaultBaseRef(cwd);
  const plan = planSimRun(collectChangedFiles(cwd, baseRef), config);
  return executePlan(cwd, plan, config);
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

export { DEFAULT_SIM_CHANGED_CONFIG, defaultBaseRef, planSimRun, readSimStamp, runSimChanged, writeSimStamp };
export type { ChangedFile, RunSimOptions, SimChangedConfig, SimPlan };
