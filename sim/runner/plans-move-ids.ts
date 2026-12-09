import type { RunId, WorkId } from "../../modules/plans/index.ts";
import { isRunId, isWorkId } from "../../modules/plans/index.ts";

function workId(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in sim");
  }
  return value;
}

function runId(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in sim");
  }
  return value;
}

export { runId, workId };
