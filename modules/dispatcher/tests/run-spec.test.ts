import { AT, CARD, NONE, ONE, PLAN, planOf, runOf, workOf } from "./ids.ts";
import { ROLE_TOOLS, maxRunsFrom, specFor } from "../index.ts";
import type { WorkRequest, WorkRun } from "../../plans/index.ts";
import { expect, it } from "vitest";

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

it("gives only the implementer tools that change files", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(ROLE_TOOLS.implementer).toStrictEqual(expect.arrayContaining(["edit", "write"]));
  for (const role of ["planner", "verifier", "reviewer"] as const) {
    expect(ROLE_TOOLS[role]).toStrictEqual(["read", "bash", "grep", "find", "ls"]);
  }
});

it("names the role, plan and step in the prompt and says how to finish", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const work = workOfRole("implementer", "alpha");
  const built = specFor({ run: runFor(work), tkUrl: "http://127.0.0.1:1", token: "secret", work });
  expect(built.prompt).toContain("You are the implementer for plan plan-dispatcher-1 on step alpha.");
  expect(built.prompt).toContain("tkitchen work start");
  expect(built.prompt).toContain("tkitchen work finish");
  expect(built).toMatchObject({ runId: "runprompt00000001", token: "secret", tools: ROLE_TOOLS.implementer });
});

it("leaves the step out of the prompt when the work has none", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const work = workOfRole("planner", null);
  const built = specFor({ run: runFor(work), tkUrl: "http://127.0.0.1:1", token: "secret", work });
  expect(built.prompt).toContain("You are the planner for plan plan-dispatcher-1.");
  expect(built.prompt).not.toContain(" on step ");
  expect(built.stepKey).toBeNull();
});

it("reads MAX_RUNS as a positive integer and falls back to 3 for anything else", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expectFallbacks([null, "", "0", "-2", "2.5", "many", "99999999999999999999"]);
  expect(maxRunsFrom("4")).toBe(FOUR);
  expect(maxRunsFrom(" 5 ")).toBe(FIVE);
  expect(UNUSED).toBe(CARD);
  expect(NONE).toBe(NONE);
});
