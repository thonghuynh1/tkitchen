import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { TaskMeta } from "vitest";
import path from "node:path";

type CaseHook = "onTestCaseResult";
type DstTraceReporter = Readonly<
  Record<CaseHook, (testCase: { readonly meta: () => Readonly<TaskMeta> }) => void> & {
    readonly onTestRunEnd: () => void;
    readonly onTestRunStart: () => void;
  }
>;
type SingleTrace = NonNullable<TaskMeta["dstTrace"]>;
type TraceFileSet = NonNullable<TaskMeta["dstTraceFiles"]>;

const SINGLE_TRACE = 1;
const NONE = 0;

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

function createDstTraceReporter(output: string): DstTraceReporter {
  const traces: SingleTrace[] = [];
  const traceFileSets: TraceFileSet[] = [];
  return {
    onTestCaseResult(testCase: { readonly meta: () => Readonly<TaskMeta> }): void {
      if (!output) {
        return;
      }
      const { dstTrace, dstTraceFiles } = testCase.meta();
      if (dstTrace) {
        traces.push(dstTrace);
      }
      if (dstTraceFiles) {
        traceFileSets.push(dstTraceFiles);
      }
    },
    onTestRunEnd(): void {
      if (!output || finishFileSet(output, traceFileSets, traces.length)) {
        return;
      }
      finishSingleTrace(output, traces);
    },
    onTestRunStart(): void {
      traces.length = 0;
      traceFileSets.length = 0;
      if (output && existsSync(output) && !statSync(output).isDirectory()) {
        rmSync(output, { force: true });
      }
    },
  };
}

export { createDstTraceReporter };
