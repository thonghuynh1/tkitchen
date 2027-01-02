import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { removeTempDir } from "./temp-dir.ts";
import { tmpdir } from "node:os";

type DstVerdict = "FAIL" | "INCONCLUSIVE" | "PASS";

interface DstMachineStats {
  readonly invariants: Readonly<
    Record<string, { readonly armed: number; readonly evaluated: number; readonly fired: number }>
  >;
  readonly machine: string;
  readonly paths: Readonly<Record<string, number>>;
  readonly rules: Readonly<Record<string, number>>;
}

interface DstReceipt {
  readonly durationMs: number;
  readonly exitCode: number;
  readonly files: readonly string[];
  readonly head: string | null;
  readonly profile: "deep" | "fast" | "smoke";
  readonly seeds: string;
  readonly stats: readonly DstMachineStats[];
}

interface DstReceiptFile extends DstReceipt {
  readonly verdict: DstVerdict;
}

interface StatsRunOutcome {
  readonly exitCode: number;
  readonly stats: readonly DstMachineStats[];
}

type CountPair = readonly [string, number];

const ZERO = 0;
const ONE = 1;
const INDENT = 2;

function formatPair(pair: CountPair): string {
  return `${pair[ZERO]}=${String(pair[ONE])}`;
}

function formatCounts(counts: Readonly<Record<string, number>>): string {
  const entries = Object.entries(counts);
  if (entries.length === ZERO) {
    return "{}";
  }
  return `{${entries.map((pair: CountPair) => formatPair(pair)).join(", ")}}`;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMachineStats(value: unknown): value is DstMachineStats {
  if (!isPlainRecord(value)) {
    return false;
  }
  return "machine" in value && "rules" in value && "paths" in value && "invariants" in value;
}

function readStatsFile(statsPath: string): readonly DstMachineStats[] {
  if (!existsSync(statsPath)) {
    return [];
  }
  const parsed: unknown = JSON.parse(readFileSync(statsPath, "utf8"));
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item) => isMachineStats(item));
}

function printStatsSummary(stats: readonly DstMachineStats[]): void {
  for (const entry of stats) {
    console.log(`dst stats [${entry.machine}]: rules=${formatCounts(entry.rules)} paths=${formatCounts(entry.paths)}`);
  }
}

function runWithStatsFile(execute: (statsPath: string) => number): StatsRunOutcome {
  const tempDir = mkdtempSync(path.join(tmpdir(), "dst-stats-"));
  const statsPath = path.join(tempDir, "stats.json");
  try {
    const exitCode = execute(statsPath);
    return { exitCode, stats: readStatsFile(statsPath) };
  } finally {
    removeTempDir(tempDir);
  }
}

function resolveDstVerdict(exitCode: number, stats: readonly DstMachineStats[]): DstVerdict {
  if (exitCode !== ZERO) {
    return "FAIL";
  }
  if (stats.length === ZERO) {
    return "INCONCLUSIVE";
  }
  return "PASS";
}

function writeJsonReceipt(receiptPath: string, payload: DstReceipt): void {
  if (receiptPath === "") {
    return;
  }
  const stamped: DstReceiptFile = { ...payload, verdict: resolveDstVerdict(payload.exitCode, payload.stats) };
  mkdirSync(path.dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(stamped, null, INDENT)}\n`, "utf8");
}

function finishDstRun(receiptPath: string, receipt: DstReceipt): number {
  writeJsonReceipt(receiptPath, receipt);
  printStatsSummary(receipt.stats);
  console.log(
    `dst: ${resolveDstVerdict(receipt.exitCode, receipt.stats)} profile=${receipt.profile} seeds=${receipt.seeds} durationMs=${String(receipt.durationMs)}`,
  );
  return receipt.exitCode;
}

function assertDstVerdict(label: string, actual: DstVerdict, expected: DstVerdict): void {
  if (actual !== expected) {
    throw new Error(`dst-stats self-test failed: ${label} (got ${actual})`);
  }
}

function selfTestDstStats(): void {
  const sample: DstMachineStats = {
    invariants: { ok: { armed: ONE, evaluated: ONE, fired: ZERO } },
    machine: "demo",
    paths: { hit: ONE },
    rules: { step: ONE },
  };
  assertDstVerdict("nonzero exit fails", resolveDstVerdict(ONE, [sample]), "FAIL");
  assertDstVerdict("zero stats inconclusive", resolveDstVerdict(ZERO, []), "INCONCLUSIVE");
  assertDstVerdict("recorded stats pass", resolveDstVerdict(ZERO, [sample]), "PASS");
}

export type { DstMachineStats, DstReceipt, DstReceiptFile, DstVerdict, StatsRunOutcome };
export {
  finishDstRun,
  printStatsSummary,
  readStatsFile,
  resolveDstVerdict,
  runWithStatsFile,
  selfTestDstStats,
  writeJsonReceipt,
};
