import type { BehavioralControl, CommandExecution, ControlOutcome } from "./altered-eval.ts";
import {
  countOccurrences,
  discoverControls,
  evaluateControlOutcome,
  filterChangedControls,
  formatExpected,
  selectControls,
  summarizeFailure,
} from "./altered-eval.ts";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { readJsonFlag, writeAlteredReceipt } from "./altered-receipt.ts";
import { env } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { removeTempDir } from "./temp-dir.ts";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

type CommandRunner = (cwd: string, command: readonly string[]) => CommandExecution;

interface RunAlteredOptions {
  readonly controls?: readonly BehavioralControl[];
  readonly copyEntries?: readonly string[];
  readonly runner?: CommandRunner;
}

interface ApplyContext {
  readonly control: BehavioralControl;
  readonly filePath: string;
  readonly original: string;
  readonly runner: CommandRunner;
  readonly workDir: string;
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const FAILURE = 1;
const SUCCESS = 0;
const DEFAULT_COPY_ENTRIES: readonly string[] = [
  "app",
  "modules",
  "sim",
  "scripts",
  "index.ts",
  "package.json",
  "tsconfig.json",
  "vitest.config.ts",
  "vitest.sim.config.ts",
  "hegel.toml",
];

function resolveExecutable(program: string): string {
  if (program === "node") {
    return process.execPath;
  }
  return program;
}

function runCommand(cwd: string, command: readonly string[]): CommandExecution {
  const [program = "", ...args] = command;
  if (program === "") {
    return { exitCode: FAILURE, output: "Empty command" };
  }
  const spawned = spawnSync(resolveExecutable(program), args, { cwd, encoding: "utf8", env: { ...env } });
  return { exitCode: spawned.status ?? FAILURE, output: `${spawned.stdout}${spawned.stderr}` };
}

function gitChangedFiles(cwd: string): readonly string[] {
  const diff = spawnSync("git", ["diff", "--name-only", "HEAD"], { cwd, encoding: "utf8" });
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd, encoding: "utf8" });
  const raw = `${diff.stdout}\n${untracked.stdout}`;
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function prepareWorkspace(sourceCwd: string, copyEntries: readonly string[]): string {
  const workDir = mkdtempSync(path.join(tmpdir(), "altered-work-"));
  for (const entry of copyEntries) {
    const from = path.join(sourceCwd, entry);
    if (existsSync(from)) {
      cpSync(from, path.join(workDir, entry), { recursive: true });
    }
  }
  const nodeModules = path.join(sourceCwd, "node_modules");
  if (existsSync(nodeModules)) {
    symlinkSync(nodeModules, path.join(workDir, "node_modules"), "junction");
  }
  return workDir;
}

function checkBaselines(workDir: string, controls: readonly BehavioralControl[], runner: CommandRunner): string | null {
  const seen = new Set<string>();
  for (const control of controls) {
    const key = control.command.join("\0");
    if (!seen.has(key)) {
      seen.add(key);
      const outcome = runner(workDir, control.command);
      if (outcome.exitCode !== SUCCESS) {
        return `unchanged baseline failed for "${control.command.join(" ")}":\n${summarizeFailure(outcome.output)}`;
      }
    }
  }
  return null;
}

function anchorError(name: string, detail: string): ControlOutcome {
  return { detail, durationMs: ZERO, name, ok: false, status: "anchor_error" };
}

function applyAndRun(context: ApplyContext): ControlOutcome {
  const started = performance.now();
  writeFileSync(context.filePath, context.original.replace(context.control.old, context.control.next), "utf8");
  try {
    const execution = context.runner(context.workDir, context.control.command);
    return evaluateControlOutcome(context.control, execution, Math.round(performance.now() - started));
  } finally {
    writeFileSync(context.filePath, context.original, "utf8");
  }
}

function runOneControl(workDir: string, control: BehavioralControl, runner: CommandRunner): ControlOutcome {
  const filePath = path.join(workDir, control.file);
  if (!existsSync(filePath)) {
    return anchorError(control.name, `file missing: ${control.file}`);
  }
  const original = readFileSync(filePath, "utf8");
  const matches = countOccurrences(original, control.old);
  if (matches !== ONE) {
    return anchorError(control.name, `anchor matched ${String(matches)} times in ${control.file} (expected 1)`);
  }
  return applyAndRun({ control, filePath, original, runner, workDir });
}

function resolveRunner(options: RunAlteredOptions): CommandRunner {
  if (options.runner) {
    return options.runner;
  }
  return runCommand;
}

function executeInWorkspace(
  sourceCwd: string,
  selected: readonly BehavioralControl[],
  options: RunAlteredOptions,
): readonly ControlOutcome[] {
  const runner = resolveRunner(options);
  const workDir = prepareWorkspace(sourceCwd, options.copyEntries ?? DEFAULT_COPY_ENTRIES);
  try {
    const baselineError = checkBaselines(workDir, selected, runner);
    if (baselineError !== null) {
      throw new Error(baselineError);
    }
    return selected.map((control) => runOneControl(workDir, control, runner));
  } finally {
    removeTempDir(workDir);
  }
}

async function runAlteredSuite(
  sourceCwd: string,
  selectors: readonly string[],
  options: RunAlteredOptions = {},
): Promise<readonly ControlOutcome[]> {
  const allControls = options.controls ?? (await discoverControls(sourceCwd));
  const selected = selectControls(allControls, selectors);
  if (selected.length === ZERO) {
    return [];
  }
  return executeInWorkspace(sourceCwd, selected, options);
}

function passLabel(ok: boolean): string {
  if (ok) {
    return "PASS";
  }
  return "FAIL";
}

function printOutcomes(outcomes: readonly ControlOutcome[], totalMs: number): number {
  let passed = ZERO;
  for (const outcome of outcomes) {
    console.log(
      `altered [${passLabel(outcome.ok)}] ${outcome.name} (${outcome.status}, ${String(outcome.durationMs)}ms): ${outcome.detail}`,
    );
    if (outcome.ok) {
      passed += ONE;
    }
  }
  const allPassed = passed === outcomes.length;
  console.log(
    `altered: ${passLabel(allPassed)} (${String(passed)}/${String(outcomes.length)} controls, ${String(totalMs)}ms)`,
  );
  if (allPassed) {
    return SUCCESS;
  }
  return FAILURE;
}

function controlKindLabel(control: BehavioralControl): string {
  if (control.expectFailure === null) {
    return "positive";
  }
  return `expect ${formatExpected(control.expectFailure)}`;
}

function printControlList(controls: readonly BehavioralControl[]): number {
  for (const control of controls) {
    console.log(`${control.name}  ${control.file}  (${controlKindLabel(control)})`);
  }
  return SUCCESS;
}

function resolvePool(
  cwd: string,
  discovered: readonly BehavioralControl[],
  mode: "all" | "changed",
): readonly BehavioralControl[] {
  if (mode === "changed") {
    return filterChangedControls(discovered, gitChangedFiles(cwd));
  }
  return discovered;
}

function selectionMode(args: readonly string[]): "all" | "changed" {
  if (args.includes("--changed")) {
    return "changed";
  }
  return "all";
}

async function runSelectedControls(
  cwd: string,
  pool: readonly BehavioralControl[],
  args: readonly string[],
): Promise<number> {
  const selectors = args.filter((arg) => !arg.startsWith("-"));
  const started = performance.now();
  const outcomes = await runAlteredSuite(cwd, selectors, { controls: pool });
  const durationMs = Math.round(performance.now() - started);
  writeAlteredReceipt({ cwd, durationMs, jsonPath: readJsonFlag(args), outcomes });
  return printOutcomes(outcomes, durationMs);
}

function handleEmptyChanged(cwd: string, args: readonly string[]): number {
  writeAlteredReceipt({ cwd, durationMs: ZERO, jsonPath: readJsonFlag(args), outcomes: [] });
  console.log("altered: INCONCLUSIVE (0 changed controls)");
  if (args.includes("--strict")) {
    return FAILURE;
  }
  return SUCCESS;
}

async function runCli(cwd: string, args: readonly string[]): Promise<number> {
  const discovered = await discoverControls(cwd);
  if (args.includes("--list")) {
    return printControlList(discovered);
  }
  const mode = selectionMode(args);
  const pool = resolvePool(cwd, discovered, mode);
  if (mode === "changed" && pool.length === ZERO) {
    return handleEmptyChanged(cwd, args);
  }
  return runSelectedControls(cwd, pool, args);
}

function isMainModule(): boolean {
  const entry = process.argv[ONE] ?? "";
  return entry !== "" && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  process.exitCode = await runCli(process.cwd(), process.argv.slice(TWO));
}

export type { CommandRunner, RunAlteredOptions };
export type { BehavioralControl, CommandExecution, ControlOutcome, ControlStatus } from "./altered-eval.ts";
export {
  countOccurrences,
  discoverControls,
  evaluateControlOutcome,
  filterChangedControls,
  selectControls,
} from "./altered-eval.ts";
export { runAlteredSuite };
