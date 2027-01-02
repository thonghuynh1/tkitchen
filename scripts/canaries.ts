import { env } from "node:process";
import { once } from "node:events";
import path from "node:path";
import { readdirSync } from "node:fs";
import { selfTestAlteredEval } from "./altered-receipt.ts";
import { selfTestArtifactFreshness } from "./artifact-freshness.ts";
import { selfTestDstStats } from "./dst-stats.ts";
import { selfTestGateIntegrity } from "./gate-integrity.ts";
import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";

interface Canary {
  readonly code: string;
  readonly file: string;
}

interface CanaryQuery {
  readonly command: string;
  readonly prefix?: string;
  readonly report: string;
}

const ROOT = "lint/canary";
const SEAMS = `${ROOT}/seams`;
const MODULE = `${ROOT}/modules/canary`;
const LINT_REPORT = String.raw`^(?<file>[^:]+):\d+:\d+: .* \[\w+\/(?<code>[^\]]+)\]$`;
const TSC_REPORT = String.raw`^(?<file>\S+)\(\d+,\d+\): error (?<code>TS\d+):`;
const SEAMS_REPORT = String.raw`error (?<code>[\w-]+): (?<file>\S+)`;
const SPLIT_RULES: ReadonlyMap<string, readonly string[]> = new Map([
  ["type-declarations", ["no-overloads", "no-pick-intersections"]],
]);
const NATIVE_RULES: readonly (readonly [string, string])[] = [
  ["typescript(ban-ts-comment)", "ban-ts-comment"],
  ["eslint(complexity)", "complexity"],
  ["eslint(no-magic-numbers)", "no-magic-numbers"],
  ["eslint(no-restricted-globals)", "no-restricted-globals"],
  ["typescript(no-floating-promises)", "no-floating-promises"],
  ["typescript(no-unsafe-type-assertion)", "no-unsafe-type-assertion"],
  ["typescript(no-explicit-any)", "no-explicit-any"],
  ["typescript(no-non-null-assertion)", "no-non-null-assertion"],
  ["typescript(switch-exhaustiveness-check)", "switch-exhaustiveness-check"],
];
const FAILURE = 1;
const NONE = 0;

function localRuleFile(rule: string): string {
  if (rule === "no-pass-through") {
    return `${MODULE}/index.ts`;
  }
  return `${MODULE}/lib/${rule}.ts`;
}

const localRules = readdirSync("lint/rules")
  .filter((file) => file.endsWith(".js"))
  .map((file) => file.slice(NONE, -".js".length))
  .flatMap((module) => SPLIT_RULES.get(module) ?? [module]);

const lintCanaries: readonly Canary[] = [
  ...localRules.map((rule) => ({ code: `local(${rule})`, file: localRuleFile(rule) })),
  ...NATIVE_RULES.map(([code, name]) => ({ code, file: `${MODULE}/lib/${name}.ts` })),
];
const tscCanaries: readonly Canary[] = [{ code: "TS2322", file: `${ROOT}/tsc/unchecked-index.ts` }];
const seamCanaries: readonly Canary[] = [
  { code: "modules-import-no-npm", file: `${SEAMS}/modules/canary/imports-npm.ts` },
  { code: "entry-points-only-from-app", file: `${SEAMS}/deep-import.ts` },
  { code: "no-circular", file: `${SEAMS}/loop-a.ts` },
  { code: "testing-only-from-tests", file: `${SEAMS}/uses-testing.ts` },
  { code: "testing-is-pure", file: `${SEAMS}/modules/testing/imports-app.ts` },
  { code: "testing-entry-only-from-tests", file: `${SEAMS}/modules/canary/uses-module-testing.ts` },
  { code: "tests-only-in-tests-folders", file: `${SEAMS}/stray.test.ts` },
  { code: "web-is-private", file: `${SEAMS}/imports-web.ts` },
  { code: "web-never-imports-node", file: `${SEAMS}/src/uses-node.ts` },
  { code: "web-reaches-app-through-web-entries", file: `${SEAMS}/src/reaches-app.ts` },
];

function key(code: string, file: string): string {
  return `${code} ${file.replaceAll("\\", "/")}`;
}

function reported(line: string, pattern: Readonly<RegExp>, prefix: string): readonly string[] {
  const match = pattern.exec(line.trimEnd());
  if (match === null) {
    return [];
  }
  const { code = "", file = "" } = match.groups ?? {};
  return [key(code, `${prefix}${file}`)];
}

function envWithLocalBin(): Readonly<NodeJS.ProcessEnv> {
  const binDir = path.resolve("node_modules", ".bin");
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const current = env[pathKey] ?? "";
  if (current === "") {
    return { ...env, [pathKey]: binDir };
  }
  return { ...env, [pathKey]: `${binDir}${path.delimiter}${current}` };
}

async function runOutput(command: string, localEnv: Readonly<NodeJS.ProcessEnv>): Promise<string> {
  const child = spawn(command, { env: localEnv, shell: true });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
  return `${stdout}${stderr}`;
}

async function caught(query: CanaryQuery, localEnv: Readonly<NodeJS.ProcessEnv>): Promise<readonly string[]> {
  const output = await runOutput(query.command, localEnv);
  const pattern = new RegExp(query.report, "u");
  const prefix = query.prefix ?? "";
  return output.split("\n").flatMap((line) => reported(line, pattern, prefix));
}

function escaped(canaries: readonly Canary[], seen: readonly string[]): readonly Canary[] {
  return canaries.filter((canary) => !seen.includes(key(canary.code, canary.file)));
}

const localEnv = envWithLocalBin();
const [lintSeen, tscSeen, seamsRootSeen, seamsModulesSeen] = await Promise.all([
  caught({ command: `oxlint -c ${ROOT}/.oxlintrc.json --format=unix ${ROOT}/modules`, report: LINT_REPORT }, localEnv),
  caught({ command: `tsc -p ${ROOT}/tsc/tsconfig.json --noEmit --pretty false`, report: TSC_REPORT }, localEnv),
  caught(
    { command: `depcruise ${SEAMS} --config .dependency-cruiser.mjs --output-type err`, report: SEAMS_REPORT },
    localEnv,
  ),
  caught(
    {
      command: `depcruise modules --config ${SEAMS}/.dependency-cruiser.mjs --output-type err`,
      prefix: `${SEAMS}/`,
      report: SEAMS_REPORT,
    },
    localEnv,
  ),
]);
const missed = [
  ...escaped(lintCanaries, lintSeen),
  ...escaped(tscCanaries, tscSeen),
  ...escaped(seamCanaries, [...seamsRootSeen, ...seamsModulesSeen]),
];
selfTestArtifactFreshness(process.cwd());
selfTestAlteredEval();
selfTestDstStats();
selfTestGateIntegrity();
for (const canary of missed) {
  console.error(`canaries: no ${canary.code} for the planted violation in ${canary.file}`);
}
if (missed.length > NONE) {
  process.exitCode = FAILURE;
}
