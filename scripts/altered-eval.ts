import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface BehavioralControl {
  readonly command: readonly string[];
  readonly expectFailure: string | readonly string[] | null;
  readonly file: string;
  readonly name: string;
  readonly next: string;
  readonly old: string;
}

type ControlStatus = "anchor_error" | "caught" | "escaped" | "passed_positive" | "unexpected_failure" | "wrong_failure";

interface ControlOutcome {
  readonly detail: string;
  readonly durationMs: number;
  readonly name: string;
  readonly ok: boolean;
  readonly status: ControlStatus;
}

interface CommandExecution {
  readonly exitCode: number;
  readonly output: string;
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SUCCESS = 0;
const TAIL_CHARS = 600;
const ALTERED_SUFFIX = ".altered.ts";
const MODULE_PREFIX = /^(?:app\/)?modules\/(?<module>[^/]+)\//u;
const MODULE_ROOTS: readonly string[] = ["app/modules", "modules"];

function countOccurrences(text: string, needle: string): number {
  if (needle === "") {
    return ZERO;
  }
  return text.split(needle).length - ONE;
}

function summarizeFailure(output: string): string {
  const all = output.split(/\r?\n/u).map((line) => line.trim());
  const errors = all.filter((line) => line.includes("Error:") || line.includes("Invariant "));
  if (errors.length > ZERO) {
    return errors.slice(ZERO, TWO).join("\n");
  }
  const trimmed = output.trim();
  if (trimmed.length <= TAIL_CHARS) {
    return trimmed;
  }
  return trimmed.slice(-TAIL_CHARS);
}

function expectedNeedles(expected: string | readonly string[]): readonly string[] {
  if (typeof expected === "string") {
    return [expected];
  }
  return expected;
}

function formatExpected(expected: string | readonly string[]): string {
  return expectedNeedles(expected)
    .map((needle) => `"${needle}"`)
    .join(" | ");
}

function evaluatePositiveOutcome(
  control: BehavioralControl,
  execution: CommandExecution,
  durationMs: number,
): ControlOutcome {
  if (execution.exitCode === SUCCESS) {
    return { detail: "positive control passed", durationMs, name: control.name, ok: true, status: "passed_positive" };
  }
  return {
    detail: `positive control failed:\n${summarizeFailure(execution.output)}`,
    durationMs,
    name: control.name,
    ok: false,
    status: "unexpected_failure",
  };
}

function evaluateControlOutcome(
  control: BehavioralControl,
  execution: CommandExecution,
  durationMs: number,
): ControlOutcome {
  if (control.expectFailure === null) {
    return evaluatePositiveOutcome(control, execution, durationMs);
  }
  const expectedText = formatExpected(control.expectFailure);
  if (execution.exitCode === SUCCESS) {
    return {
      detail: `mutant escaped (expected ${expectedText})`,
      durationMs,
      name: control.name,
      ok: false,
      status: "escaped",
    };
  }
  const matched = expectedNeedles(control.expectFailure).find((needle) => execution.output.includes(needle)) ?? "";
  if (matched !== "") {
    return { detail: `caught "${matched}"`, durationMs, name: control.name, ok: true, status: "caught" };
  }
  return {
    detail: `wrong failure (expected ${expectedText}):\n${summarizeFailure(execution.output)}`,
    durationMs,
    name: control.name,
    ok: false,
    status: "wrong_failure",
  };
}

function matchesSelector(control: BehavioralControl, selector: string): boolean {
  return control.name === selector || control.name.startsWith(`${selector}/`);
}

const REQUIRED_FIELDS: readonly string[] = ["command", "file", "name", "next", "old"];

function matchesForSelector(controls: readonly BehavioralControl[], selector: string): readonly BehavioralControl[] {
  const matched = controls.filter((control) => matchesSelector(control, selector));
  if (matched.length === ZERO) {
    throw new Error(`Unknown altered control or module: ${selector}`);
  }
  return matched;
}

function selectControls(
  controls: readonly BehavioralControl[],
  selectors: readonly string[],
): readonly BehavioralControl[] {
  if (selectors.length === ZERO) {
    return controls;
  }
  const chosen: BehavioralControl[] = [];
  const seen = new Set<string>();
  for (const control of selectors.flatMap((selector) => matchesForSelector(controls, selector))) {
    if (!seen.has(control.name)) {
      seen.add(control.name);
      chosen.push(control);
    }
  }
  return chosen;
}

function moduleOf(relPath: string): string {
  const normalized = relPath.replaceAll("\\", "/");
  const match = MODULE_PREFIX.exec(normalized);
  if (match === null) {
    return "";
  }
  const { groups } = match;
  if (!groups) {
    return "";
  }
  return groups["module"] ?? "";
}

function filterChangedControls(
  controls: readonly BehavioralControl[],
  changedFiles: readonly string[],
): readonly BehavioralControl[] {
  const normalizedFiles = new Set(changedFiles.map((file) => file.replaceAll("\\", "/")));
  const changedModules = new Set(changedFiles.map((file) => moduleOf(file)).filter((mod) => mod !== ""));
  return controls.filter((control) => {
    const filePath = control.file.replaceAll("\\", "/");
    const ownerModule = moduleOf(filePath);
    return normalizedFiles.has(filePath) || (ownerModule !== "" && changedModules.has(ownerModule));
  });
}

function walkAlteredFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walkAlteredFiles(full));
    } else if (entry.name.endsWith(ALTERED_SUFFIX)) {
      found.push(full);
    }
  }
  return found.toSorted((left, right) => left.localeCompare(right));
}

function findAlteredInRoot(rootDir: string): readonly string[] {
  if (!existsSync(rootDir)) {
    return [];
  }
  const found: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      found.push(...walkAlteredFiles(path.join(rootDir, entry.name, "tests")));
    }
  }
  return found;
}

function findAlteredFiles(cwd: string): readonly string[] {
  const found = MODULE_ROOTS.flatMap((rel) => findAlteredInRoot(path.join(cwd, rel)));
  return found.toSorted((left, right) => left.localeCompare(right));
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBehavioralControl(value: unknown): value is BehavioralControl {
  if (!isPlainRecord(value)) {
    return false;
  }
  return REQUIRED_FIELDS.every((field) => field in value);
}

function extractControlsArray(loaded: unknown, filePath: string): readonly unknown[] {
  if (!isPlainRecord(loaded) || !Array.isArray(loaded["controls"])) {
    throw new Error(`Altered control file must export a controls array: ${filePath}`);
  }
  return loaded["controls"];
}

async function loadControlsFromFile(filePath: string): Promise<readonly BehavioralControl[]> {
  const loaded: unknown = await import(pathToFileURL(filePath).href);
  const items = extractControlsArray(loaded, filePath);
  if (!items.every((item) => isBehavioralControl(item))) {
    throw new Error(`Invalid BehavioralControl entry in ${filePath}`);
  }
  return items;
}

function mergeUniqueControls(lists: readonly (readonly BehavioralControl[])[]): readonly BehavioralControl[] {
  const all: BehavioralControl[] = [];
  const seen = new Set<string>();
  for (const control of lists.flat()) {
    if (seen.has(control.name)) {
      throw new Error(`Duplicate altered control name: ${control.name}`);
    }
    seen.add(control.name);
    all.push(control);
  }
  return all;
}

async function discoverControls(cwd: string): Promise<readonly BehavioralControl[]> {
  const files = findAlteredFiles(cwd);
  const lists = await Promise.all(files.map(async (file) => loadControlsFromFile(file)));
  return mergeUniqueControls(lists);
}

export type { BehavioralControl, CommandExecution, ControlOutcome, ControlStatus };
export {
  countOccurrences,
  discoverControls,
  evaluateControlOutcome,
  filterChangedControls,
  formatExpected,
  selectControls,
  summarizeFailure,
};
