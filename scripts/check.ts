import type { CachePolicy, RepoSnapshot, StepCacheBucket, StepFingerprint } from "./check-cache.ts";
import { cleanHeadSha, writeFullPassStamp } from "./sim-stamp.ts";
import {
  collectRepoSnapshot,
  computeBucketFingerprint,
  hasCachedPass,
  recordCachedPass,
  shortHash,
} from "./check-cache.ts";
import { spawn, spawnSync } from "node:child_process";
import { env } from "node:process";
import { once } from "node:events";
import path from "node:path";
import { text } from "node:stream/consumers";
import { withHeavyRunLock } from "./resource-budget.ts";

interface StepOutcome {
  readonly cachedHash: string | null;
  readonly output: string;
  readonly passed: boolean;
  readonly step: string;
}

interface CacheCandidate {
  readonly envSalt: string;
  readonly key: string;
}

interface StepPlan {
  readonly bucket: StepCacheBucket;
  readonly cacheCandidates: readonly CacheCandidate[];
  readonly command: string;
  readonly fingerprint: StepFingerprint;
  readonly step: string;
  readonly writeKey: string;
}

interface RunContext {
  readonly cwd: string;
  readonly localEnv: Readonly<NodeJS.ProcessEnv>;
  readonly snapshot: RepoSnapshot;
}

const CACHE_POLICY: CachePolicy = {
  canaryFiles: [
    ".oxlintrc.json .dependency-cruiser.mjs GLOSSARY.md tsconfig.json scripts/canaries.ts scripts/lint-ratchet.ts",
    "scripts/altered-eval.ts scripts/altered-receipt.ts scripts/artifact-freshness.ts scripts/check-cache.ts",
    "scripts/dst-stats.ts scripts/gate-integrity.ts scripts/gate-integrity-rules.ts scripts/sim-stamp.ts",
  ].flatMap((line) => line.split(" ")),
  extraCodeFiles: ["GLOSSARY.md"],
};
const PARALLEL_STEPS: ReadonlySet<string> = new Set(
  "lint types seams structure knip format canaries gate web".split(" "),
);
const STEPS: ReadonlyMap<string, string> = new Map([
  ["lint", "node scripts/lint-ratchet.ts"],
  ["types", "tsc --noEmit --incremental && tsc -p src/tsconfig.json --noEmit --incremental"],
  ["seams", "depcruise modules index.ts src sim scripts deploy fixtures --config .dependency-cruiser.mjs --cache"],
  ["structure", "node scripts/check-module-structure.mjs"],
  ["knip", "knip --production --include exports,types,files,dependencies"],
  ["format", "oxfmt --check ."],
  ["canaries", "node scripts/canaries.ts"],
  ["gate", "node scripts/gate-integrity.ts"],
  ["web", "vite build"],
  ["tests", "node scripts/test-scope.ts --unit"],
  ["sim", "node scripts/test-scope.ts --sim"],
  ["altered", "node scripts/altered.ts --changed"],
]);
const TIER2_ONLY_STEPS: ReadonlySet<string> = new Set(["altered"]);
const STEP_BUCKETS: ReadonlyMap<string, StepCacheBucket> = new Map([
  ["lint", "code"],
  ["types", "code"],
  ["seams", "code"],
  ["structure", "code"],
  ["knip", "code"],
  ["format", "all-non-scratch"],
  ["canaries", "canaries"],
  ["gate", "code"],
  ["web", "web"],
  ["tests", "code"],
  ["sim", "code"],
  ["altered", "code"],
]);
const ALL = "--all";
const MERGE = "--merge";
const NO_CACHE_FLAG = "--no-cache";
const JOB = "--job=";
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;
const IS_MERGE = process.argv.includes(MERGE);
const RUN_ALL = process.argv.includes(ALL) || IS_MERGE;
const USE_CACHE = !process.argv.includes(NO_CACHE_FLAG);

function requestedSteps(): readonly string[] {
  const job = process.argv.find((argument) => argument.startsWith(JOB)) ?? "";
  if (job !== "") {
    return [job.slice(JOB.length)];
  }
  const allSteps = [...STEPS.keys()];
  if (RUN_ALL) {
    return allSteps;
  }
  return allSteps.filter((step) => !TIER2_ONLY_STEPS.has(step));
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
function simEnvSalt(baseEnv: Readonly<NodeJS.ProcessEnv>, mode: "full" | "scoped"): string {
  return `${mode}:${baseEnv["DST_PROFILE"] ?? ""}:${baseEnv["DST_SEEDS"] ?? ""}`;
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
function testIdentity(): {
  readonly cacheCandidates: readonly CacheCandidate[];
  readonly writeCandidate: CacheCandidate;
} {
  const fullCandidate: CacheCandidate = { envSalt: "full:coverage", key: "tests:full" };
  if (RUN_ALL) {
    return { cacheCandidates: [fullCandidate], writeCandidate: fullCandidate };
  }
  const scopedCandidate: CacheCandidate = { envSalt: "scoped", key: "tests:scoped" };
  return { cacheCandidates: [fullCandidate, scopedCandidate], writeCandidate: scopedCandidate };
}
function simIdentity(baseEnv: Readonly<NodeJS.ProcessEnv>): {
  readonly cacheCandidates: readonly CacheCandidate[];
  readonly writeCandidate: CacheCandidate;
} {
  const fullCandidate: CacheCandidate = { envSalt: simEnvSalt(baseEnv, "full"), key: "sim:full" };
  if (RUN_ALL) {
    return { cacheCandidates: [fullCandidate], writeCandidate: fullCandidate };
  }
  const scopedCandidate: CacheCandidate = { envSalt: simEnvSalt(baseEnv, "scoped"), key: "sim:scoped" };
  return { cacheCandidates: [fullCandidate, scopedCandidate], writeCandidate: scopedCandidate };
}

function cacheIdentityForStep(
  step: string,
  baseEnv: Readonly<NodeJS.ProcessEnv>,
): { readonly cacheCandidates: readonly CacheCandidate[]; readonly writeCandidate: CacheCandidate } {
  if (step === "tests") {
    return testIdentity();
  }
  if (step === "sim") {
    return simIdentity(baseEnv);
  }
  const single: CacheCandidate = { envSalt: "", key: step };
  return { cacheCandidates: [single], writeCandidate: single };
}
function buildStepPlan(step: string, context: RunContext): StepPlan | null {
  const command = stepCommand(step);
  const bucket = STEP_BUCKETS.get(step) ?? null;
  if (command === "" || bucket === null) {
    return null;
  }
  const identity = cacheIdentityForStep(step, context.localEnv);
  const fingerprint = computeBucketFingerprint(context.snapshot, {
    bucket,
    envSalt: identity.writeCandidate.envSalt,
    policy: CACHE_POLICY,
    step: identity.writeCandidate.key,
  });
  return {
    bucket,
    cacheCandidates: identity.cacheCandidates,
    command,
    fingerprint,
    step,
    writeKey: identity.writeCandidate.key,
  };
}
function cachedHashForPlan(plan: StepPlan, context: RunContext): string | null {
  if (!USE_CACHE || !context.snapshot.ok) {
    return null;
  }
  for (const candidate of plan.cacheCandidates) {
    const fp = computeBucketFingerprint(context.snapshot, {
      bucket: plan.bucket,
      envSalt: candidate.envSalt,
      policy: CACHE_POLICY,
      step: candidate.key,
    });
    if (hasCachedPass(context.cwd, candidate.key, fp.hash)) {
      return fp.hash;
    }
  }
  return null;
}
function missingOutcome(step: string): StepOutcome {
  return { cachedHash: null, output: `No such step. Steps: ${[...STEPS.keys()].join(", ")}`, passed: false, step };
}
function recordIfCleanPass(context: RunContext, plan: StepPlan, passed: boolean): void {
  if (passed && plan.fingerprint.clean) {
    recordCachedPass(context.cwd, plan.writeKey, plan.fingerprint.hash);
  }
}
async function execParallelPlan(plan: StepPlan, context: RunContext): Promise<StepOutcome> {
  const child = spawn(plan.command, { env: context.localEnv, shell: true });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
  const passed = child.exitCode === SUCCESS;
  recordIfCleanPass(context, plan, passed);
  return { cachedHash: null, output: `${stdout}${stderr}`, passed, step: plan.step };
}
async function runParallelStep(step: string, context: RunContext): Promise<StepOutcome> {
  const plan = buildStepPlan(step, context);
  if (plan === null) {
    return missingOutcome(step);
  }
  const hit = cachedHashForPlan(plan, context);
  if (hit !== null) {
    return { cachedHash: hit, output: "", passed: true, step };
  }
  return execParallelPlan(plan, context);
}
function runSerialStep(step: string, context: RunContext): StepOutcome {
  const plan = buildStepPlan(step, context);
  if (plan === null) {
    return missingOutcome(step);
  }
  const hit = cachedHashForPlan(plan, context);
  if (hit !== null) {
    return { cachedHash: hit, output: "", passed: true, step };
  }
  const run = spawnSync(plan.command, { encoding: "utf8", env: context.localEnv, shell: true });
  const passed = run.status === SUCCESS;
  recordIfCleanPass(context, plan, passed);
  return { cachedHash: null, output: `${run.stdout}${run.stderr}`, passed, step };
}
function reportOutcome(outcome: StepOutcome): boolean {
  if (outcome.passed) {
    if (outcome.cachedHash !== null) {
      console.log(`${outcome.step}: PASS (cached ${shortHash(outcome.cachedHash)})`);
      return true;
    }
    console.log(`${outcome.step}: PASS`);
    return true;
  }
  console.log(`${outcome.step}: FAIL\n${outcome.output}`);
  return false;
}
function needsHeavyLock(wave: readonly string[], context: RunContext): boolean {
  if (!RUN_ALL) {
    return false;
  }
  return wave.some((step) => {
    const plan = buildStepPlan(step, context);
    return plan !== null && cachedHashForPlan(plan, context) === null;
  });
}
function runSerialWave(wave: readonly string[], context: RunContext): readonly StepOutcome[] {
  if (needsHeavyLock(wave, context)) {
    return withHeavyRunLock("check:all", () => wave.map((step) => runSerialStep(step, context)));
  }
  return wave.map((step) => runSerialStep(step, context));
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
const context: RunContext = { cwd, localEnv: envWithLocalBin(env), snapshot: collectRepoSnapshot(cwd) };
const parallelWave = requested.filter((step) => PARALLEL_STEPS.has(step));
const serialWave = requested.filter((step) => !PARALLEL_STEPS.has(step));
const parallelOutcomes = await Promise.all(parallelWave.map(async (step) => runParallelStep(step, context)));
const serialOutcomes = runSerialWave(serialWave, context);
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
