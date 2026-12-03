import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

interface Canary {
  readonly code: string;
  readonly file: string;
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

function caught(command: string, report: string, prefix = ""): readonly string[] {
  const run = spawnSync(`pnpm exec ${command}`, { encoding: "utf8", shell: true });
  const pattern = new RegExp(report, "u");
  return `${run.stdout}${run.stderr}`.split("\n").flatMap((line) => reported(line, pattern, prefix));
}

function escaped(canaries: readonly Canary[], seen: readonly string[]): readonly Canary[] {
  return canaries.filter((canary) => !seen.includes(key(canary.code, canary.file)));
}

const missed = [
  ...escaped(lintCanaries, caught(`oxlint -c ${ROOT}/.oxlintrc.json --format=unix ${ROOT}/modules`, LINT_REPORT)),
  ...escaped(tscCanaries, caught(`tsc -p ${ROOT}/tsc/tsconfig.json --noEmit --pretty false`, TSC_REPORT)),
  ...escaped(seamCanaries, [
    ...caught(`depcruise ${SEAMS} --config .dependency-cruiser.mjs --output-type err`, SEAMS_REPORT),
    ...caught(
      `depcruise modules --config ${SEAMS}/.dependency-cruiser.mjs --output-type err`,
      SEAMS_REPORT,
      `${SEAMS}/`,
    ),
  ]),
];
for (const canary of missed) {
  console.error(`canaries: no ${canary.code} for the planted violation in ${canary.file}`);
}
if (missed.length > NONE) {
  process.exitCode = FAILURE;
}
