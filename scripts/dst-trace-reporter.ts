import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { TaskMeta } from "vitest";
import path from "node:path";

type CaseHook = "onTestCaseResult";
type DstTraceReporter = Readonly<
  Record<CaseHook, (testCase: { readonly meta: () => Readonly<TaskMeta> }) => void> & {
    readonly onTestRunEnd: () => void;
    readonly onTestRunStart: () => void;
  }
>;

const SINGLE_TRACE = 1;

function createDstTraceReporter(output: string): DstTraceReporter {
  const traces: NonNullable<TaskMeta["dstTrace"]>[] = [];
  return {
    onTestCaseResult(testCase: { readonly meta: () => Readonly<TaskMeta> }): void {
      const { dstTrace } = testCase.meta();
      if (output && dstTrace) {
        traces.push(dstTrace);
      }
    },
    onTestRunEnd(): void {
      if (!output) {
        return;
      }
      if (traces.length > SINGLE_TRACE) {
        throw new Error("DST_TRACE_OUT received multiple traces. Filter the run to one test with a file path or -t.");
      }
      const [trace] = traces;
      if (!trace) {
        throw new Error("DST_TRACE_OUT received no trace. Select one passing test that projects state.");
      }
      const jsonl = trace.map((entry) => JSON.stringify(entry)).join("\n");
      mkdirSync(path.dirname(output), { recursive: true });
      writeFileSync(output, `${jsonl}\n`);
    },
    onTestRunStart(): void {
      traces.length = 0;
      if (output) {
        rmSync(output, { force: true });
      }
    },
  };
}

export { createDstTraceReporter };
