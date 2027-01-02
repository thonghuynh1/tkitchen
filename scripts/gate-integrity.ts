import type { GateInspectOptions, GateViolation, GateViolationKind, VirtualFile } from "./gate-integrity-rules.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { inspectVirtualRepo, normalizeRel } from "./gate-integrity-rules.ts";
import type { BehavioralControl } from "./altered-eval.ts";
import type { Dirent } from "node:fs";
import { discoverControls } from "./altered-eval.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ZERO = 0;
const ONE = 1;
const FAILURE = 1;
const SUCCESS = 0;
const SCAN_ROOTS: readonly string[] = ["deploy", "modules", "scripts", "sim", "src"];
const SKIP_DIRS: ReadonlySet<string> = new Set([".git", "coverage", "dist", "node_modules"]);
const GATE_SCRIPTS: readonly string[] = ["scripts/check.ts", "scripts/dst.ts", "scripts/test-scope.ts"];
const EXTRA_VITEST_CONFIG_RE = /^vitest\..+\.config\.[cm]?[jt]s$/u;
const OPT_IN_VITEST_CONFIGS: ReadonlyMap<string, string> = new Map([
  ["vitest.fabric.config.ts", "wrangler Dynamic Fabric E2E needs built web assets; run by `pnpm run fabric:e2e`"],
]);

function isInterestingFile(name: string): boolean {
  return (
    name.endsWith(".test.ts") ||
    name.endsWith(".spec.ts") ||
    name.endsWith(".sim.ts") ||
    name.endsWith(".altered.ts") ||
    name.endsWith(".contract.ts")
  );
}

function walkRepoTests(rootCwd: string, dirPath: string): readonly VirtualFile[] {
  if (!existsSync(dirPath)) {
    return [];
  }
  function collectEntry(entry: Readonly<Dirent>): readonly VirtualFile[] {
    if (SKIP_DIRS.has(entry.name)) {
      return [];
    }
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      return walkRepoTests(rootCwd, full);
    }
    if (isInterestingFile(entry.name)) {
      return [{ content: readFileSync(full, "utf8"), relPath: normalizeRel(path.relative(rootCwd, full)) }];
    }
    return [];
  }
  return readdirSync(dirPath, { withFileTypes: true }).flatMap((entry: Readonly<Dirent>) => collectEntry(entry));
}

function packageScriptText(cwd: string): string {
  const manifestPath = path.join(cwd, "package.json");
  if (!existsSync(manifestPath)) {
    return "";
  }
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof manifest !== "object" || manifest === null || !("scripts" in manifest)) {
    return "";
  }
  return JSON.stringify(manifest.scripts);
}

function isDeclaredOptIn(name: string, scriptText: string): boolean {
  return OPT_IN_VITEST_CONFIGS.has(name) && scriptText.includes(name);
}

function readExtraVitestConfigs(cwd: string): readonly string[] {
  const scriptText = packageScriptText(cwd);
  return readdirSync(cwd)
    .filter((name) => EXTRA_VITEST_CONFIG_RE.test(name))
    .filter((name) => !isDeclaredOptIn(name, scriptText))
    .map((name) => normalizeRel(name));
}

function readGateScriptTexts(cwd: string): readonly string[] {
  return GATE_SCRIPTS.map((rel) => path.join(cwd, rel))
    .filter((full) => existsSync(full))
    .map((full) => readFileSync(full, "utf8"));
}

function buildOptions(cwd: string, options: GateInspectOptions | null): GateInspectOptions {
  const base: GateInspectOptions = {
    allowSimWithoutAltered: [],
    gateScriptTexts: readGateScriptTexts(cwd),
    vitestConfigs: readExtraVitestConfigs(cwd),
  };
  if (options === null) {
    return base;
  }
  return { ...base, ...options };
}

async function checkGateIntegrity(
  cwd: string,
  options: GateInspectOptions | null = null,
): Promise<readonly GateViolation[]> {
  const files = SCAN_ROOTS.flatMap((root) => walkRepoTests(cwd, path.join(cwd, root)));
  const controls = await discoverControls(cwd);
  return inspectVirtualRepo(files, controls, buildOptions(cwd, options));
}

function assertViolationKind(
  label: string,
  violations: readonly GateViolation[],
  expected: GateViolationKind | "none",
): void {
  if (expected === "none") {
    if (violations.length !== ZERO) {
      throw new Error(`gate-integrity self-test failed: ${label}`);
    }
    return;
  }
  if (!violations.some((item) => item.kind === expected)) {
    throw new Error(`gate-integrity self-test failed: ${label}`);
  }
}

function buildFixtures(): { readonly control: BehavioralControl; readonly validFile: VirtualFile } {
  const validFile: VirtualFile = {
    content: 'it("works", () => { expect(1).toBe(1); });',
    relPath: "modules/demo/tests/demo.test.ts",
  };
  const control: BehavioralControl = {
    command: ["node", "vitest", "run", "modules/demo/tests/demo.test.ts"],
    expectFailure: "works",
    file: "modules/demo/lib/demo.ts",
    name: "demo/rule",
    next: "b",
    old: "a",
  };
  return { control, validFile };
}

function verifyContractDelegation(): void {
  const files: readonly VirtualFile[] = [
    {
      content: 'import { runContract } from "./demo.contract.ts"; runContract();',
      relPath: "modules/a/tests/a.test.ts",
    },
    { content: 'it("contract", () => { expect(1).toBe(1); });', relPath: "modules/a/tests/demo.contract.ts" },
  ];
  assertViolationKind("contract delegation passes", inspectVirtualRepo(files, []), "none");
}

function selfTestGateIntegrity(): void {
  const { control, validFile } = buildFixtures();
  assertViolationKind("clean fixture passes", inspectVirtualRepo([validFile], [control]), "none");
  verifyContractDelegation();
  assertViolationKind(
    "orphan .spec.ts rejected",
    inspectVirtualRepo([{ content: validFile.content, relPath: "modules/demo/tests/orphan.spec.ts" }], []),
    "ORPHAN_TEST_FILE",
  );
  assertViolationKind(
    "hollow .test.ts rejected",
    inspectVirtualRepo([{ content: "export const helper = 1;", relPath: validFile.relPath }], []),
    "HOLLOW_TEST_FILE",
  );
  assertViolationKind(
    "silent skip rejected",
    inspectVirtualRepo([{ content: 'it.skip("x", () => { expect(1).toBe(1); });', relPath: validFile.relPath }], []),
    "SILENT_SKIP_TEST",
  );
  assertViolationKind(
    "dead altered target rejected",
    inspectVirtualRepo([validFile], [{ ...control, command: ["vitest", "modules/demo/tests/missing.test.ts"] }]),
    "DEAD_ALTERED_TARGET",
  );
  assertViolationKind(
    "unwired vitest config rejected",
    inspectVirtualRepo([validFile], [], {
      gateScriptTexts: ["vitest.config.ts"],
      vitestConfigs: ["vitest.extra.config.ts"],
    }),
    "UNWIRED_VITEST_CONFIG",
  );
  assertViolationKind(
    "sim without altered rejected",
    inspectVirtualRepo([{ content: validFile.content, relPath: "modules/demo/tests/demo.sim.ts" }], []),
    "SIM_WITHOUT_ALTERED",
  );
}

async function runCli(cwd: string): Promise<number> {
  selfTestGateIntegrity();
  const violations = await checkGateIntegrity(cwd);
  if (violations.length === ZERO) {
    console.log("gate-integrity: PASS (self-test 8/8, 0 violations)");
    return SUCCESS;
  }
  for (const violation of violations) {
    console.error(`${violation.kind}: ${violation.file} — ${violation.detail}`);
  }
  return FAILURE;
}

function isMainModule(): boolean {
  const entry = process.argv[ONE] ?? "";
  return entry !== "" && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  process.exitCode = await runCli(process.cwd());
}

export type { GateInspectOptions, GateViolation, GateViolationKind, VirtualFile } from "./gate-integrity-rules.ts";
export { inspectVirtualRepo } from "./gate-integrity-rules.ts";
export { checkGateIntegrity, selfTestGateIntegrity };
