import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { TaskMeta } from "vitest";
import path from "node:path";

interface DstReporterOutputs {
  readonly statsOutput?: string;
  readonly traceOutput: string;
}

interface NormalizedOutputs {
  readonly statsOutput: string;
  readonly traceOutput: string;
}

type CaseHook = "onTestCaseResult";
type DstTraceReporter = Readonly<
  Record<CaseHook, (testCase: { readonly meta: () => Readonly<TaskMeta> }) => void> & {
    readonly onTestRunEnd: () => void;
    readonly onTestRunStart: () => void;
  }
>;
type SingleTrace = NonNullable<TaskMeta["dstTrace"]>;
type TraceFileSet = NonNullable<TaskMeta["dstTraceFiles"]>;
type SingleStats = NonNullable<TaskMeta["dstStats"]>;

const SINGLE_TRACE = 1;
const NONE = 0;
const INDENT = 2;

function normalizeOutputs(outputs: string | DstReporterOutputs): NormalizedOutputs {
  if (typeof outputs === "string") {
    return { statsOutput: "", traceOutput: outputs };
  }
  return { statsOutput: outputs.statsOutput ?? "", traceOutput: outputs.traceOutput };
}

function writeJsonl(filePath: string, trace: SingleTrace): void {
  const jsonl = trace.map((entry) => JSON.stringify(entry)).join("\n");
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${jsonl}\n`);
}

function writeTraceFileSet(dir: string, files: TraceFileSet): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, entries] of Object.entries(files)) {
    writeJsonl(path.join(dir, name), entries);
  }
}

function finishFileSet(output: string, fileSets: readonly TraceFileSet[], singleCount: number): boolean {
  if (fileSets.length > SINGLE_TRACE) {
    throw new Error("DST_TRACE_OUT received multiple trace directories. Filter the run to one test.");
  }
  const [fileSet] = fileSets;
  if (!fileSet) {
    return false;
  }
  if (singleCount > NONE) {
    throw new Error("DST_TRACE_OUT received both single-file and multi-file traces.");
  }
  writeTraceFileSet(output, fileSet);
  return true;
}

function finishSingleTrace(output: string, traces: readonly SingleTrace[]): void {
  if (traces.length > SINGLE_TRACE) {
    throw new Error("DST_TRACE_OUT received multiple traces. Filter the run to one test with a file path or -t.");
  }
  const [trace] = traces;
  if (!trace) {
    throw new Error("DST_TRACE_OUT received no trace. Select one passing test that projects state.");
  }
  writeJsonl(output, trace);
}

function flushStats(statsOutput: string, stats: readonly SingleStats[]): void {
  if (!statsOutput || stats.length === NONE) {
    return;
  }
  mkdirSync(path.dirname(statsOutput), { recursive: true });
  writeFileSync(statsOutput, `${JSON.stringify(stats, null, INDENT)}\n`);
}

function resetOutput(filePath: string): void {
  if (filePath && existsSync(filePath) && !statSync(filePath).isDirectory()) {
    rmSync(filePath, { force: true });
  }
}

function createDstTraceReporter(outputs: string | DstReporterOutputs): DstTraceReporter {
  const { statsOutput, traceOutput } = normalizeOutputs(outputs);
  const traces: SingleTrace[] = [];
  const traceFileSets: TraceFileSet[] = [];
  const stats: SingleStats[] = [];
  function recordTraces(meta: Readonly<TaskMeta>): void {
    if (!traceOutput) {
      return;
    }
    if (meta.dstTrace) {
      traces.push(meta.dstTrace);
    }
    if (meta.dstTraceFiles) {
      traceFileSets.push(meta.dstTraceFiles);
    }
  }
  return {
    onTestCaseResult(testCase: { readonly meta: () => Readonly<TaskMeta> }): void {
      const meta = testCase.meta();
      recordTraces(meta);
      if (statsOutput && meta.dstStats) {
        stats.push(meta.dstStats);
      }
    },
    onTestRunEnd(): void {
      flushStats(statsOutput, stats);
      if (!traceOutput || finishFileSet(traceOutput, traceFileSets, traces.length)) {
        return;
      }
      finishSingleTrace(traceOutput, traces);
    },
    onTestRunStart(): void {
      traces.length = NONE;
      traceFileSets.length = NONE;
      stats.length = NONE;
      resetOutput(traceOutput);
      resetOutput(statsOutput);
    },
  };
}

export type { DstReporterOutputs };
export { createDstTraceReporter };
