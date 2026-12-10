import type { WorkRequest, WorkRole, WorkRun } from "../../plans/index.ts";
import type { RunSpec } from "./contract.ts";

const READ_ONLY_TOOLS: readonly string[] = ["read", "bash", "grep", "find", "ls"];
const EDITING_TOOLS: readonly string[] = [...READ_ONLY_TOOLS, "edit", "write"];

const ROLE_TOOLS: Readonly<Record<WorkRole, readonly string[]>> = {
  implementer: EDITING_TOOLS,
  planner: EDITING_TOOLS,
  reviewer: READ_ONLY_TOOLS,
  verifier: READ_ONLY_TOOLS,
};

const DEFAULT_MAX_RUNS = 3;
const POSITIVE_INTEGER = /^[1-9][0-9]*$/u;

function maxRunsFrom(value: string | null): number {
  if (value === null || !POSITIVE_INTEGER.test(value.trim())) {
    return DEFAULT_MAX_RUNS;
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed)) {
    return DEFAULT_MAX_RUNS;
  }
  return parsed;
}

function runPrompt(): string {
  return "Run `tkitchen guide` and do what it says";
}

function specFor(input: {
  readonly model?: string | null;
  readonly run: WorkRun;
  readonly tkUrl: string;
  readonly token: string;
  readonly work: WorkRequest;
}): RunSpec {
  const { model = null, run, tkUrl, token, work } = input;
  return {
    brief: work.brief,
    model,
    planId: work.planId,
    prompt: runPrompt(),
    resumeFrom: work.resumeFrom,
    role: work.role,
    runId: run.id,
    stepKey: work.stepKey,
    tkUrl,
    token,
    tools: ROLE_TOOLS[work.role],
    workId: work.id,
  };
}

export { DEFAULT_MAX_RUNS, ROLE_TOOLS, maxRunsFrom, runPrompt, specFor };
