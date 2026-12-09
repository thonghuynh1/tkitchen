import { env } from "node:process";
import { spawnSync } from "node:child_process";

const STEPS: ReadonlyMap<string, string> = new Map([
  ["lint", "node scripts/lint-ratchet.ts"],
  ["types", "tsc --noEmit --incremental && tsc -p src/tsconfig.json --noEmit --incremental"],
  ["seams", "depcruise modules index.ts src sim scripts deploy fixtures --config .dependency-cruiser.mjs"],
  ["structure", "node scripts/check-module-structure.mjs"],
  ["knip", "knip --production --include exports,types,files,dependencies"],
  ["format", "oxfmt --check ."],
  ["canaries", "node scripts/canaries.ts"],
  ["tests", "vitest run --coverage"],
  ["sim", "node scripts/sim-changed.ts"],
  ["web", "vite build"],
]);
const ALL = "--all";
const JOB = "--job=";
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;

function requestedSteps(): readonly string[] {
  const job = process.argv.find((argument) => argument.startsWith(JOB)) ?? "";
  if (job === "") {
    return [...STEPS.keys()];
  }
  return [job.slice(JOB.length)];
}

function withPnpmExec(command: string): string {
  return command
    .split(" && ")
    .map((part) => `pnpm exec ${part}`)
    .join(" && ");
}

function stepEnv(step: string): Readonly<NodeJS.ProcessEnv> {
  if (step !== "sim") {
    return env;
  }
  if (process.argv.includes(ALL)) {
    return { ...env, HEGEL_DEFAULT_PROFILE: "deep" };
  }
  return { ...env, HEGEL_DEFAULT_PROFILE: "fast" };
}

function stepCommand(step: string): string {
  const command = STEPS.get(step) ?? "";
  if (step === "sim" && process.argv.includes(ALL)) {
    return `${command} --full`;
  }
  return command;
}

function passes(step: string): boolean {
  const command = stepCommand(step);
  if (command === "") {
    console.log(`${step}: FAIL\nNo such step. Steps: ${[...STEPS.keys()].join(", ")}`);
    return false;
  }
  const run = spawnSync(withPnpmExec(command), { encoding: "utf8", env: stepEnv(step), shell: true });
  if (run.status === SUCCESS) {
    console.log(`${step}: PASS`);
    return true;
  }
  console.log(`${step}: FAIL\n${run.stdout}${run.stderr}`);
  return false;
}

const failed = requestedSteps().filter((step) => !passes(step));
if (failed.length === NONE) {
  console.log("RESULT: PASS");
} else {
  console.log(`RESULT: FAIL (${failed.join(", ")})`);
  process.exitCode = FAILURE;
}
