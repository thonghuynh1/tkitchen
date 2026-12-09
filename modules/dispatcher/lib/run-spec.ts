import type { WorkRequest, WorkRole, WorkRun } from "../../plans/index.ts";
import type { RunSpec } from "./contract.ts";

const READ_ONLY_TOOLS: readonly string[] = ["read", "bash", "grep", "find", "ls"];
const EDITING_TOOLS: readonly string[] = [...READ_ONLY_TOOLS, "edit", "write"];

const ROLE_TOOLS: Readonly<Record<WorkRole, readonly string[]>> = {
  implementer: EDITING_TOOLS,
  planner: READ_ONLY_TOOLS,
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

function stepClause(stepKey: string | null): string {
  if (stepKey === null) {
    return "";
  }
  return ` on step ${stepKey}`;
}

function runPrompt(work: WorkRequest): string {
  return [
    `You are the ${work.role} for plan ${work.planId}${stepClause(work.stepKey)}.`,
    "Run `tkitchen work start` first: it prints your brief, the plan and any notes.",
    "Use `tkitchen plan`, `tkitchen question` and `tkitchen step` for everything you change.",
    'When you are done, run `tkitchen work finish`, adding `--concern "<what is wrong>"` if something needs a person.',
  ].join(" ");
}

function specFor(input: {
  readonly run: WorkRun;
  readonly tkUrl: string;
  readonly token: string;
  readonly work: WorkRequest;
}): RunSpec {
  const { run, tkUrl, token, work } = input;
  return {
    brief: work.brief,
    planId: work.planId,
    prompt: runPrompt(work),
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
