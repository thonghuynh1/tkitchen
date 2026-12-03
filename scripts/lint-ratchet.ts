import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const BASELINE_PATH = "lint/baseline.json";
const WRITE = process.argv.includes("--write");
const SUCCESS = 0;
const FAILURE = 1;
const NONE = 0;

interface OxlintDiagnostic {
  readonly code?: string;
  readonly filename?: string;
  readonly severity?: string;
}

interface OxlintReport {
  readonly diagnostics?: readonly OxlintDiagnostic[];
}

function normalizePath(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function collectCounts(): ReadonlyMap<string, number> {
  const run = spawnSync("pnpm exec oxlint --disable-nested-config --format=json", {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    shell: true,
  });
  const raw = run.stdout.trim();
  if (raw === "") {
    if (run.status !== SUCCESS) {
      throw new Error(`oxlint failed without JSON output:\n${run.stderr}`);
    }
    return new Map();
  }
  const parsed = JSON.parse(raw) as OxlintReport;
  const counts = new Map<string, number>();
  for (const diag of parsed.diagnostics ?? []) {
    if (diag.severity !== "error" && diag.severity !== undefined) {
      continue;
    }
    const file = normalizePath(diag.filename ?? "<unknown>");
    const code = diag.code ?? "<unknown>";
    const key = `${file}::${code}`;
    counts.set(key, (counts.get(key) ?? NONE) + 1);
  }
  return counts;
}

function toSortedRecord(counts: ReadonlyMap<string, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of [...counts.keys()].sort()) {
    const value = counts.get(key);
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

const current = collectCounts();
if (WRITE) {
  const sorted = toSortedRecord(current);
  writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
  const total = [...current.values()].reduce((sum, count) => sum + count, NONE);
  console.log(`Wrote ${BASELINE_PATH}: ${current.size} file-rule entries (${total} total baseline diagnostics).`);
  process.exit(SUCCESS);
}

if (!existsSync(BASELINE_PATH)) {
  console.error(`Missing ${BASELINE_PATH}. Run pnpm run lint:baseline to generate it.`);
  process.exit(FAILURE);
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>;
const regressions: string[] = [];
for (const [key, count] of [...current.entries()].sort()) {
  const allowed = baseline[key] ?? NONE;
  if (count > allowed) {
    regressions.push(`${key}: ${count} > baseline ${allowed} (+${count - allowed})`);
  }
}

if (regressions.length > NONE) {
  console.error(`Lint ratchet failed with ${regressions.length} regressed file-rule entries:`);
  for (const line of regressions.slice(NONE, 50)) {
    console.error(`  ${line}`);
  }
  if (regressions.length > 50) {
    console.error(`  ... and ${regressions.length - 50} more`);
  }
  process.exit(FAILURE);
}

let reducible = NONE;
for (const [key, allowed] of Object.entries(baseline)) {
  const now = current.get(key) ?? NONE;
  if (now < allowed) {
    reducible += allowed - now;
  }
}

const total = [...current.values()].reduce((sum, count) => sum + count, NONE);
console.log(`Lint ratchet PASS: ${total} diagnostics within baseline (${reducible} reducible).`);
