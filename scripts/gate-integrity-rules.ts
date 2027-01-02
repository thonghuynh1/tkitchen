import type { BehavioralControl } from "./altered-eval.ts";
import path from "node:path";

type GateViolationKind =
  | "DEAD_ALTERED_TARGET"
  | "HOLLOW_TEST_FILE"
  | "ORPHAN_TEST_FILE"
  | "SILENT_SKIP_TEST"
  | "SIM_WITHOUT_ALTERED"
  | "UNWIRED_VITEST_CONFIG";

interface GateViolation {
  readonly detail: string;
  readonly file: string;
  readonly kind: GateViolationKind;
}

interface VirtualFile {
  readonly content: string;
  readonly relPath: string;
}

interface GateInspectOptions {
  readonly allowSimWithoutAltered?: readonly string[];
  readonly gateScriptTexts?: readonly string[];
  readonly vitestConfigs?: readonly string[];
}

const UNIT_TEST_PATH_PATTERNS: readonly RegExp[] = [
  /^modules\/[^/]+\/tests\/.+\.test\.ts$/u,
  /^scripts\/tests\/.+\.test\.ts$/u,
  /^src\/tests\/.+\.test\.ts$/u,
  /^deploy\/(?:.+\/)?[^/]+\.test\.ts$/u,
];
const SIM_PATH_PATTERNS: readonly RegExp[] = [/^sim\/.+\.sim\.ts$/u];
const ALTERED_PATH_PATTERNS: readonly RegExp[] = [/^modules\/[^/]+\/tests\/.+\.altered\.ts$/u];
const MODULE_TEST_RE = /^modules\/(?<mod>[^/]+)\/tests\//u;
const TEST_BLOCK_RE = /\b(?:it|test)(?:\.(?:concurrent|each|only|skip))?\s*\(/u;
const ASSERTION_RE = /\b(?:assert|expect|runDstAsync)\b/u;
const SILENT_SKIP_RE = /^\s*(?:describe|it|test)\.(?:only|skip)\s*\(/mu;
const CONTRACT_IMPORT_RE = /from\s+["'](?<spec>\.[^"']+\.contract\.ts)["']/gu;
const ONE = 1;
const COMMAND_TEST_FILE_RE = /\.(?:sim|test)\.ts$/u;

function normalizeRel(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function matchesAny(relPath: string, patterns: readonly Readonly<RegExp>[]): boolean {
  return patterns.some((pattern: Readonly<RegExp>) => pattern.test(relPath));
}

function isIncludedTestFile(relPath: string): boolean {
  return matchesAny(relPath, UNIT_TEST_PATH_PATTERNS) || matchesAny(relPath, SIM_PATH_PATTERNS);
}

function hasDirectAssertions(content: string): boolean {
  return TEST_BLOCK_RE.test(content) && ASSERTION_RE.test(content);
}

function matchNamedGroup(pattern: Readonly<RegExp>, text: string, key: string): string {
  const match = pattern.exec(text);
  if (match === null) {
    return "";
  }
  const groups = match.groups ?? null;
  if (groups === null) {
    return "";
  }
  return groups[key] ?? "";
}

function importedContractPaths(relPath: string, content: string): readonly string[] {
  const dir = path.posix.dirname(relPath);
  const paths: string[] = [];
  for (const match of content.matchAll(CONTRACT_IMPORT_RE)) {
    const spec = match[ONE] ?? "";
    if (spec !== "") {
      paths.push(path.posix.normalize(path.posix.join(dir, spec)));
    }
  }
  return paths;
}

function delegatesToContract(rel: string, content: string, byPath: ReadonlyMap<string, string>): boolean {
  const contracts = importedContractPaths(rel, content);
  return contracts.some((contractPath) => hasDirectAssertions(byPath.get(contractPath) ?? ""));
}

function checkAlteredPath(rel: string): readonly GateViolation[] {
  if (matchesAny(rel, ALTERED_PATH_PATTERNS)) {
    return [];
  }
  return [
    { detail: "altered control file sits outside discovered module tests/", file: rel, kind: "ORPHAN_TEST_FILE" },
  ];
}

function checkExecutableTestFile(
  rel: string,
  content: string,
  byPath: ReadonlyMap<string, string>,
): readonly GateViolation[] {
  if (!isIncludedTestFile(rel)) {
    return [{ detail: "test or sim file sits outside vitest include paths", file: rel, kind: "ORPHAN_TEST_FILE" }];
  }
  const violations: GateViolation[] = [];
  if (!hasDirectAssertions(content) && !delegatesToContract(rel, content, byPath)) {
    violations.push({
      detail: "test file has no test block or no assertion (expect/assert/runDstAsync)",
      file: rel,
      kind: "HOLLOW_TEST_FILE",
    });
  }
  if (SILENT_SKIP_RE.test(content)) {
    violations.push({
      detail: "remove .skip/.only from gate test files so tests cannot silently pass",
      file: rel,
      kind: "SILENT_SKIP_TEST",
    });
  }
  return violations;
}

function checkTestLikePath(file: VirtualFile, byPath: ReadonlyMap<string, string>): readonly GateViolation[] {
  const rel = normalizeRel(file.relPath);
  if (rel.endsWith(".spec.ts")) {
    return [
      { detail: "use *.test.ts or *.sim.ts so Vitest runs it in pnpm check", file: rel, kind: "ORPHAN_TEST_FILE" },
    ];
  }
  if (rel.endsWith(".altered.ts")) {
    return checkAlteredPath(rel);
  }
  if (rel.endsWith(".test.ts") || rel.endsWith(".sim.ts")) {
    return checkExecutableTestFile(rel, file.content, byPath);
  }
  return [];
}

function commandTestFiles(control: BehavioralControl): readonly string[] {
  return control.command.filter((arg) => COMMAND_TEST_FILE_RE.test(arg)).map((arg) => normalizeRel(arg));
}

function checkAlteredCommands(
  controls: readonly BehavioralControl[],
  existingFiles: ReadonlySet<string>,
): readonly GateViolation[] {
  const violations: GateViolation[] = [];
  for (const control of controls) {
    for (const testFile of commandTestFiles(control)) {
      if (!existingFiles.has(testFile) || !isIncludedTestFile(testFile)) {
        violations.push({
          detail: `control "${control.name}" invokes missing or non-gate test "${testFile}"`,
          file: normalizeRel(control.file),
          kind: "DEAD_ALTERED_TARGET",
        });
      }
    }
  }
  return violations;
}

function checkVitestConfigs(configs: readonly string[], gateTexts: readonly string[]): readonly GateViolation[] {
  const combined = gateTexts.join("\n");
  return configs
    .map((cfg) => normalizeRel(cfg))
    .filter((cfg) => !combined.includes(cfg))
    .map((cfg) => ({
      detail: `config "${cfg}" is not referenced by any gate script`,
      file: cfg,
      kind: "UNWIRED_VITEST_CONFIG" as const,
    }));
}

function moduleForPath(relPath: string): string {
  return matchNamedGroup(MODULE_TEST_RE, relPath, "mod");
}

function checkSimAlteredCoverage(
  files: readonly VirtualFile[],
  allowList: ReadonlySet<string>,
): readonly GateViolation[] {
  const alteredModules = new Set(
    files
      .map((file) => normalizeRel(file.relPath))
      .filter((rel) => rel.endsWith(".altered.ts"))
      .map((rel) => moduleForPath(rel))
      .filter((mod) => mod !== ""),
  );
  return files
    .map((file) => normalizeRel(file.relPath))
    .filter((rel) => rel.endsWith(".sim.ts"))
    .flatMap((rel) => {
      const mod = moduleForPath(rel);
      if (mod === "" || alteredModules.has(mod) || allowList.has(mod)) {
        return [];
      }
      return [
        {
          detail: `module "${mod}" owns a .sim.ts suite without any *.altered.ts behavioral control`,
          file: rel,
          kind: "SIM_WITHOUT_ALTERED" as const,
        },
      ];
    });
}

interface ResolvedOptions {
  readonly allowSimWithoutAltered: readonly string[];
  readonly gateScriptTexts: readonly string[];
  readonly vitestConfigs: readonly string[];
}

function resolveOptions(options: GateInspectOptions | null): ResolvedOptions {
  if (options === null) {
    return { allowSimWithoutAltered: [], gateScriptTexts: [], vitestConfigs: [] };
  }
  return {
    allowSimWithoutAltered: options.allowSimWithoutAltered ?? [],
    gateScriptTexts: options.gateScriptTexts ?? [],
    vitestConfigs: options.vitestConfigs ?? [],
  };
}

function inspectVirtualRepo(
  files: readonly VirtualFile[],
  controls: readonly BehavioralControl[],
  options: GateInspectOptions | null = null,
): readonly GateViolation[] {
  const byPath = new Map(files.map((file) => [normalizeRel(file.relPath), file.content]));
  const existing = new Set(byPath.keys());
  const resolved = resolveOptions(options);
  const allow = new Set(resolved.allowSimWithoutAltered);
  return [
    ...files.flatMap((file) => checkTestLikePath(file, byPath)),
    ...checkAlteredCommands(controls, existing),
    ...checkVitestConfigs(resolved.vitestConfigs, resolved.gateScriptTexts),
    ...checkSimAlteredCoverage(files, allow),
  ];
}

export type { GateInspectOptions, GateViolation, GateViolationKind, VirtualFile };
export { inspectVirtualRepo, normalizeRel };
