import { planOf, runOf, workOf } from "./ids.ts";
import type { RunSpec } from "../index.ts";

function specOf(over: Partial<RunSpec> = {}): RunSpec {
  return {
    brief: "do it",
    model: null,
    planId: planOf("plan-launch-0001"),
    prompt: "You are the implementer.",
    resumeFrom: null,
    role: "implementer",
    runId: runOf("runlaunch00000001"),
    stepKey: "alpha",
    tkUrl: "http://127.0.0.1:4321",
    token: "secret-run-token",
    tools: ["read", "bash"],
    workId: workOf("work-launch-0001"),
    ...over,
  };
}

export { specOf };
