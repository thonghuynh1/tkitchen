import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { removeTempDir } from "./temp-dir.ts";
import { tmpdir } from "node:os";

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

function verdictLabel(exitCode: number): string {
  if (exitCode === ZERO) {
    return "PASS";
  }
  return "FAIL";
}

function writeJsonReceipt(receiptPath: string, payload: DstReceipt): void {
  if (receiptPath === "") {
    return;
  }
  mkdirSync(path.dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(payload, null, INDENT)}\n`, "utf8");
}

function finishDstRun(receiptPath: string, receipt: DstReceipt): number {
  writeJsonReceipt(receiptPath, receipt);
  printStatsSummary(receipt.stats);
  console.log(
    `dst: ${verdictLabel(receipt.exitCode)} profile=${receipt.profile} seeds=${receipt.seeds} durationMs=${String(receipt.durationMs)}`,
  );
  return receipt.exitCode;
}

export type { DstMachineStats, DstReceipt, StatsRunOutcome };
export { finishDstRun, printStatsSummary, readStatsFile, runWithStatsFile, writeJsonReceipt };
