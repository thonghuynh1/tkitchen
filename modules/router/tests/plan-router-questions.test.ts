import {
  ONE,
  TWO,
  ZERO,
  askQuestion,
  emitFinishedRun,
  routerDispositionOutcomes,
  saveInitialDraft,
  startPlannerRun,
  withRouterEnv,
} from "./plan-router-fixture.ts";
import { expect, it } from "vitest";

it("notes a clean planner finish whose only open question predates the run (D75)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    saveInitialDraft(env);
    askQuestion(env, "Already asked before this run");
    startPlannerRun(env, "oldq-000001", ONE);
    emitFinishedRun(env, { role: "planner", tag: "oldq-000001" });
    env.router.drain();
    expect(env.judgeWakes()).toHaveLength(ZERO);
    expect(env.notes.size).toBe(ONE);
    expect(routerDispositionOutcomes(env)).toStrictEqual(["noted"]);
  });
});

it("wakes judge when a planner run leaves a new open question (D75)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    saveInitialDraft(env);
    askQuestion(env, "Already asked before this run");
    startPlannerRun(env, "newq-000001", TWO);
    askQuestion(env, "Asked during this run");
    emitFinishedRun(env, { role: "planner", tag: "newq-000001" });
    env.router.drain();
    expect(env.judgeWakes()).toHaveLength(ONE);
    expect(env.notes.size).toBe(ZERO);
    expect(routerDispositionOutcomes(env)).toStrictEqual(["handed_to_judge"]);
  });
});
