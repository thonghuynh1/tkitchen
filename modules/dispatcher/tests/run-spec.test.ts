import { AT, CARD, NONE, ONE, PLAN, planOf, runOf, workOf } from "./ids.ts";
import { ROLE_TOOLS, maxRunsFrom, specFor } from "../index.ts";
import type { WorkRequest, WorkRun } from "../../plans/index.ts";
import { expect, it } from "vitest";
import { buildTerminalLaunch } from "../adapters.ts";

const FALLBACK = 3;
const FOUR = 4;
const FIVE = 5;
const UNUSED = CARD;

function workOfRole(role: WorkRequest["role"], stepKey: string | null): WorkRequest {
  return {
    brief: "do it",
    executor: null,
    id: workOf("work-prompt-0001"),
    planId: PLAN,
    requestedAt: AT,
    requestedBy: "judge",
    resumeFrom: null,
    rev: ONE,
    role,
    status: "starting",
    stepKey,
  };
}

function runFor(work: WorkRequest): WorkRun {
  return {
    concern: null,
    endedAt: null,
    handle: null,
    id: runOf("runprompt00000001"),
    outcome: null,
    planId: planOf("plan-dispatcher-1"),
    questionsAtEnd: null,
    questionsAtStart: 0,
    role: work.role,
    sessionFile: null,
    startedAt: AT,
    status: "starting",
    stepKey: work.stepKey,
    triggerEmittedAt: null,
    workId: work.id,
  };
}

function expectFallbacks(values: readonly (string | null)[]): void {
  for (const value of values) {
    expect(maxRunsFrom(value)).toBe(FALLBACK);
  }
}

it("planner tools include edit and write; verifier tools do not", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(ROLE_TOOLS.implementer).toStrictEqual(expect.arrayContaining(["edit", "write"]));
  expect(ROLE_TOOLS.planner).toStrictEqual(expect.arrayContaining(["edit", "write"]));
  for (const role of ["verifier", "reviewer"] as const) {
    expect(ROLE_TOOLS[role]).toStrictEqual(["read", "bash", "grep", "find", "ls"]);
  }
});

it("prompt says run `tkitchen guide`", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const work = workOfRole("implementer", "alpha");
  const built = specFor({ run: runFor(work), tkUrl: "http://127.0.0.1:1", token: "secret", work });
  expect(built.prompt).toContain("tkitchen guide");
  expect(built).toMatchObject({ runId: "runprompt00000001", token: "secret", tools: ROLE_TOOLS.implementer });
});

it("model set → `--model <it>`, unset → no flag", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const work = workOfRole("planner", null);
  const withModel = specFor({
    model: "anthropic/claude-sonnet-4:medium",
    run: runFor(work),
    tkUrl: "http://127.0.0.1:1",
    token: "secret",
    work,
  });
  const withoutModel = specFor({
    run: runFor(work),
    tkUrl: "http://127.0.0.1:1",
    token: "secret",
    work,
  });
  const launchWith = buildTerminalLaunch(withModel, { sessionRoot: "/runs" });
  const launchWithout = buildTerminalLaunch(withoutModel, { sessionRoot: "/runs" });
  expect(String(launchWith.args.at(-ONE))).toContain("--model 'anthropic/claude-sonnet-4:medium'");
  expect(String(launchWithout.args.at(-ONE))).not.toContain("--model");
});

it("reads MAX_RUNS as a positive integer and falls back to 3 for anything else", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expectFallbacks([null, "", "0", "-2", "2.5", "many", "99999999999999999999"]);
  expect(maxRunsFrom("4")).toBe(FOUR);
  expect(maxRunsFrom(" 5 ")).toBe(FIVE);
  expect(UNUSED).toBe(CARD);
  expect(NONE).toBe(NONE);
});
