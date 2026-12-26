import { cleanHeadSha, readFullPassStamp, writeFullPassStamp } from "./sim-stamp.ts";
import { spawn, spawnSync } from "node:child_process";
import { env } from "node:process";
import { once } from "node:events";
import path from "node:path";
import { text } from "node:stream/consumers";
import { withHeavyRunLock } from "./resource-budget.ts";

interface StepOutcome {
  readonly output: string;
  readonly passed: boolean;
  readonly step: string;
}

const PARALLEL_STEPS: ReadonlySet<string> = new Set([
  "lint",
  "types",
  "seams",
  "structure",
  "knip",
  "format",
  "canaries",
  "web",
]);
const STEPS: ReadonlyMap<string, string> = new Map([
  ["lint", "node scripts/lint-ratchet.ts"],
  ["types", "tsc --noEmit --incremental && tsc -p src/tsconfig.json --noEmit --incremental"],
  ["seams", "depcruise modules index.ts src sim scripts deploy fixtures --config .dependency-cruiser.mjs"],
  ["structure", "node scripts/check-module-structure.mjs"],
  ["knip", "knip --production --include exports,types,files,dependencies"],
  ["format", "oxfmt --check ."],
  ["canaries", "node scripts/canaries.ts"],
  ["web", "vite build"],
  ["tests", "node scripts/test-scope.ts --unit"],
  ["sim", "node scripts/test-scope.ts --sim"],
]);
const ALL = "--all";
const MERGE = "--merge";
const JOB = "--job=";
const SHORT_SHA_START = 0;
const SHORT_SHA_LEN = 7;
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;
const IS_MERGE = process.argv.includes(MERGE);
const RUN_ALL = process.argv.includes(ALL) || IS_MERGE;

function requestedSteps(): readonly string[] {
  const job = process.argv.find((argument) => argument.startsWith(JOB)) ?? "";
  if (job === "") {
    return [...STEPS.keys()];
  }
  return [job.slice(JOB.length)];
}

function envWithLocalBin(baseEnv: Readonly<NodeJS.ProcessEnv>): Readonly<NodeJS.ProcessEnv> {
  const binDir = path.resolve("node_modules", ".bin");
  const pathKey = Object.keys(baseEnv).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const current = baseEnv[pathKey] ?? "";
  if (current === "") {
    return { ...baseEnv, [pathKey]: binDir };
  }
  return { ...baseEnv, [pathKey]: `${binDir}${path.delimiter}${current}` };
}

function stepCommand(step: string): string {
  const command = STEPS.get(step) ?? "";
  if (!RUN_ALL) {
    return command;
  }
  if (step === "tests") {
    return "node scripts/test-scope.ts --unit --full -- --coverage";
  }
  if (step === "sim") {
    return "node scripts/test-scope.ts --sim --full";
  }
  return command;
}

async function runParallelStep(step: string, baseEnv: Readonly<NodeJS.ProcessEnv>): Promise<StepOutcome> {
  const command = stepCommand(step);
  if (command === "") {
    return { output: `No such step. Steps: ${[...STEPS.keys()].join(", ")}`, passed: false, step };
  }
  const child = spawn(command, { env: baseEnv, shell: true });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
  return { output: `${stdout}${stderr}`, passed: child.exitCode === SUCCESS, step };
}

function runSerialStep(step: string, baseEnv: Readonly<NodeJS.ProcessEnv>): StepOutcome {
  const command = stepCommand(step);
  if (command === "") {
    return { output: `No such step. Steps: ${[...STEPS.keys()].join(", ")}`, passed: false, step };
  }
  const run = spawnSync(command, { encoding: "utf8", env: baseEnv, shell: true });
  return { output: `${run.stdout}${run.stderr}`, passed: run.status === SUCCESS, step };
}

function reportOutcome(outcome: StepOutcome): boolean {
  if (outcome.passed) {
    console.log(`${outcome.step}: PASS`);
    return true;
  }
  console.log(`${outcome.step}: FAIL\n${outcome.output}`);
  return false;
}

function runSerialWave(wave: readonly string[], baseEnv: Readonly<NodeJS.ProcessEnv>): readonly StepOutcome[] {
  if (RUN_ALL) {
    return withHeavyRunLock("check:all", () => wave.map((step) => runSerialStep(step, baseEnv)));
  }
  return wave.map((step) => runSerialStep(step, baseEnv));
}

function isMergeCached(cwd: string, requested: readonly string[]): boolean {
  if (!IS_MERGE || requested.length !== STEPS.size) {
    return false;
  }
  const head = cleanHeadSha(cwd);
  if (head !== null && readFullPassStamp(cwd) === head) {
    console.log(`merge: PASS (cached full check for ${head.slice(SHORT_SHA_START, SHORT_SHA_LEN)})`);
    console.log("RESULT: PASS");
    return true;
  }
  return false;
}

function stampFullPass(cwd: string, requested: readonly string[]): void {
  if (!RUN_ALL || requested.length !== STEPS.size) {
    return;
  }
  const head = cleanHeadSha(cwd);
  if (head !== null) {
    writeFullPassStamp(cwd, head);
  }
}

const cwd = process.cwd();
const requested = requestedSteps();
if (!isMergeCached(cwd, requested)) {
  const localEnv = envWithLocalBin(env);
  const parallelWave = requested.filter((step) => PARALLEL_STEPS.has(step));
  const serialWave = requested.filter((step) => !PARALLEL_STEPS.has(step));
  const parallelOutcomes = await Promise.all(parallelWave.map(async (step) => runParallelStep(step, localEnv)));
  const serialOutcomes = runSerialWave(serialWave, localEnv);
  const failed = [...parallelOutcomes, ...serialOutcomes]
    .filter((outcome) => !reportOutcome(outcome))
    .map((outcome) => outcome.step);
  if (failed.length === NONE) {
    stampFullPass(cwd, requested);
    console.log("RESULT: PASS");
  } else {
    console.log(`RESULT: FAIL (${failed.join(", ")})`);
    process.exitCode = FAILURE;
  }
}
