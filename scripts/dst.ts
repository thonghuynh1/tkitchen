import { cleanHeadSha, writeSimStamp } from "./sim-stamp.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runSimChanged } from "./sim-changed.ts";
import { spawnSync } from "node:child_process";
import { withHeavyRunLock } from "./resource-budget.ts";

type DstCommand =
  | { readonly baseRef: string; readonly kind: "changed" }
  | {
      readonly files: readonly string[];
      readonly jsonPath: string;
      readonly kind: "deep";
      readonly seeds: string;
      readonly tracePath: string;
    }
  | { readonly kind: "help" }
  | { readonly files: readonly string[]; readonly kind: "replay"; readonly seed: string }
  | { readonly files: readonly string[]; readonly kind: "smoke"; readonly seeds: string };

interface DstReceipt {
  readonly durationMs: number;
  readonly exitCode: number;
  readonly files: readonly string[];
  readonly head: string | null;
  readonly profile: "deep" | "fast" | "smoke";
  readonly seeds: string;
}

interface ParsedFlags {
  readonly baseRef: string;
  readonly files: readonly string[];
  readonly jsonPath: string;
  readonly seed: string;
  readonly seeds: string;
  readonly tracePath: string;
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SUCCESS = 0;
const FAILURE = 1;
const SMOKE_TIMEOUT_MS = "15000";
const REPLAY_TIMEOUT_MS = "30000";
const DEEP_TIMEOUT_MS = "120000";
const DEFAULT_SMOKE_SEEDS = "20";
const DEFAULT_DEEP_SEEDS = "2000";
const SIM_PROJECT_ARGS = ["--config", "vitest.sim.config.ts"] as const;
const VALUE_FLAGS = new Set(["--base", "--json", "--seed", "--seeds", "--trace"]);
const HELP_TEXT = [
  "Usage:",
  "  pnpm dst smoke [files...]                             Fast edit loop (20 cases, no shrink, 15s timeout)",
  "  pnpm dst replay <file> --seed=<n>                     Replay one failing seed with shrinking",
  "  pnpm dst changed [--base <ref>]                       Change-scoped fast DST gate (100 cases, no shrink)",
  "  pnpm dst deep [files...] [--seeds=N] [--trace=PATH] [--json=PATH]  Deep indicate/merge sweep under host lock",
].join("\n");

function readPrefixedFlag(args: readonly string[], prefix: string): string {
  const match = args.find((arg) => arg.startsWith(prefix)) ?? "";
  if (match === "") {
    return "";
  }
  return match.slice(prefix.length);
}

function readPairedFlag(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  if (index < ZERO) {
    return "";
  }
  return args[index + ONE] ?? "";
}

function readFlag(args: readonly string[], name: string): string {
  const prefixed = readPrefixedFlag(args, `${name}=`);
  if (prefixed !== "") {
    return prefixed;
  }
  return readPairedFlag(args, name);
}

function previousArg(args: readonly string[], index: number): string {
  if (index <= ZERO) {
    return "";
  }
  return args[index - ONE] ?? "";
}

function isFileArg(args: readonly string[], index: number): boolean {
  const arg = args[index] ?? "";
  if (arg === "" || arg.startsWith("-")) {
    return false;
  }
  return !VALUE_FLAGS.has(previousArg(args, index));
}

function collectFiles(args: readonly string[]): readonly string[] {
  return args.filter((_arg, index) => isFileArg(args, index));
}

function parseFlags(args: readonly string[]): ParsedFlags {
  return {
    baseRef: readFlag(args, "--base"),
    files: collectFiles(args),
    jsonPath: readFlag(args, "--json"),
    seed: readFlag(args, "--seed"),
    seeds: readFlag(args, "--seeds"),
    tracePath: readFlag(args, "--trace"),
  };
}

function buildCommand(mode: string, flags: ParsedFlags): DstCommand {
  if (mode === "smoke") {
    return { files: flags.files, kind: "smoke", seeds: flags.seeds };
  }
  if (mode === "replay") {
    return { files: flags.files, kind: "replay", seed: flags.seed };
  }
  if (mode === "changed") {
    return { baseRef: flags.baseRef, kind: "changed" };
  }
  if (mode === "deep") {
    return {
      files: flags.files,
      jsonPath: flags.jsonPath,
      kind: "deep",
      seeds: flags.seeds,
      tracePath: flags.tracePath,
    };
  }
  return { kind: "help" };
}

function parseDstArgs(argv: readonly string[]): DstCommand {
  const mode = argv[ZERO] ?? "help";
  return buildCommand(mode, parseFlags(argv.slice(ONE)));
}

function runVitest(cwd: string, args: readonly string[], extraEnv: Readonly<NodeJS.ProcessEnv>): number {
  const vitestEntry = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
  const outcome = spawnSync(process.execPath, [vitestEntry, ...args], {
    cwd,
    env: { ...env, ...extraEnv },
    stdio: "inherit",
  });
  return outcome.status ?? FAILURE;
}

function writeReceipt(receiptPath: string, receipt: DstReceipt): void {
  if (receiptPath === "") {
    return;
  }
  mkdirSync(path.dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, TWO)}\n`, "utf8");
}

function verdictLabel(exitCode: number): string {
  if (exitCode === SUCCESS) {
    return "PASS";
  }
  return "FAIL";
}

function seedLabel(explicit: string, fallback: string): string {
  if (explicit !== "") {
    return explicit;
  }
  return fallback;
}

function buildSmokeEnv(seeds: string): Record<string, string> {
  const extraEnv: Record<string, string> = {
    DST_NO_SHRINK: "1",
    DST_PROFILE: "smoke",
    HEGEL_DEFAULT_PROFILE: "smoke",
    SIM_NO_SHRINK: "1",
  };
  if (seeds !== "") {
    extraEnv["DST_SEEDS"] = seeds;
    extraEnv["HEGEL_TEST_CASES"] = seeds;
  }
  return extraEnv;
}

function runSmoke(cwd: string, command: Extract<DstCommand, { readonly kind: "smoke" }>): number {
  const args = ["run", ...SIM_PROJECT_ARGS, "--testTimeout", SMOKE_TIMEOUT_MS, ...command.files];
  const started = performance.now();
  const exitCode = runVitest(cwd, args, buildSmokeEnv(command.seeds));
  const durationMs = Math.round(performance.now() - started);
  const seeds = seedLabel(command.seeds, DEFAULT_SMOKE_SEEDS);
  console.log(`dst: ${verdictLabel(exitCode)} profile=smoke seeds=${seeds} durationMs=${String(durationMs)}`);
  return exitCode;
}

function runReplay(cwd: string, command: Extract<DstCommand, { readonly kind: "replay" }>): number {
  if (command.seed === "" || command.files.length === ZERO) {
    console.error("dst replay requires a file and --seed=<n>");
    return FAILURE;
  }
  const extraEnv: Record<string, string> = {
    DST_NO_SHRINK: "0",
    DST_PROFILE: "smoke",
    DST_SEED: command.seed,
    DST_SEEDS: "1",
    HEGEL_DEFAULT_PROFILE: "smoke",
    HEGEL_SEED: command.seed,
    HEGEL_TEST_CASES: "1",
    SIM_SEED: command.seed,
  };
  const args = ["run", ...SIM_PROJECT_ARGS, "--testTimeout", REPLAY_TIMEOUT_MS, ...command.files];
  return runVitest(cwd, args, extraEnv);
}

function runChanged(cwd: string, command: Extract<DstCommand, { readonly kind: "changed" }>): number {
  env["HEGEL_DEFAULT_PROFILE"] = "fast";
  env["DST_PROFILE"] = "fast";
  env["DST_NO_SHRINK"] = "1";
  env["SIM_NO_SHRINK"] = "1";
  if (command.baseRef === "") {
    return runSimChanged(cwd);
  }
  return runSimChanged(cwd, { baseRef: command.baseRef });
}

function buildDeepEnv(command: Extract<DstCommand, { readonly kind: "deep" }>): Record<string, string> {
  const extraEnv: Record<string, string> = {
    DST_NO_SHRINK: "0",
    DST_PROFILE: "deep",
    HEGEL_DEFAULT_PROFILE: "deep",
  };
  if (command.seeds !== "") {
    extraEnv["DST_SEEDS"] = command.seeds;
    extraEnv["HEGEL_TEST_CASES"] = command.seeds;
  }
  if (command.tracePath !== "") {
    extraEnv["DST_TRACE_OUT"] = command.tracePath;
  }
  return extraEnv;
}

function stampDeepPass(cwd: string, exitCode: number, files: readonly string[]): string | null {
  const head = cleanHeadSha(cwd);
  if (exitCode === SUCCESS && files.length === ZERO && head !== null) {
    writeSimStamp(cwd, head);
  }
  return head;
}

function runDeepUnlocked(cwd: string, command: Extract<DstCommand, { readonly kind: "deep" }>): number {
  const started = performance.now();
  const args = ["run", ...SIM_PROJECT_ARGS, "--testTimeout", DEEP_TIMEOUT_MS, ...command.files];
  const exitCode = runVitest(cwd, args, buildDeepEnv(command));
  const durationMs = Math.round(performance.now() - started);
  const head = stampDeepPass(cwd, exitCode, command.files);
  const seeds = seedLabel(command.seeds, DEFAULT_DEEP_SEEDS);
  writeReceipt(command.jsonPath, { durationMs, exitCode, files: command.files, head, profile: "deep", seeds });
  console.log(`dst: ${verdictLabel(exitCode)} profile=deep seeds=${seeds} durationMs=${String(durationMs)}`);
  return exitCode;
}

function runDeep(cwd: string, command: Extract<DstCommand, { readonly kind: "deep" }>): number {
  return withHeavyRunLock("dst:deep", () => runDeepUnlocked(cwd, command));
}

function executeDst(cwd: string, command: DstCommand): number {
  if (command.kind === "help") {
    console.log(HELP_TEXT);
    return SUCCESS;
  }
  if (command.kind === "smoke") {
    return runSmoke(cwd, command);
  }
  if (command.kind === "replay") {
    return runReplay(cwd, command);
  }
  if (command.kind === "changed") {
    return runChanged(cwd, command);
  }
  return runDeep(cwd, command);
}

function isMainModule(): boolean {
  const entry = process.argv[ONE] ?? "";
  return entry !== "" && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  process.exitCode = executeDst(process.cwd(), parseDstArgs(process.argv.slice(TWO)));
}

export { executeDst, parseDstArgs };
export type { DstCommand, DstReceipt };
