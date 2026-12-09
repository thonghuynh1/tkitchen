import {
  CARD,
  ONE,
  PLAN,
  PLANNER_SESSION,
  TWO,
  VERIFIER_BY,
  ZERO,
  approveAndHandOver,
  completeImplementation,
  completeReviewAndMerge,
  emitFinishedRun,
  firstStepVersion,
  planAct,
  planSummary,
  routerDispositionOutcomes,
  saveInitialDraft,
  withRouterEnv,
} from "./plan-router-fixture.ts";
import { expect, it } from "vitest";

it("queues verifier and submits verified plan with zero judge calls (INV-027)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    saveInitialDraft(env);
    const plannerNoteId = emitFinishedRun(env, { role: "planner", tag: "planner-0001" });
    env.router.drain();
    expect(env.plans.listWork(PLAN).some((work) => work.role === "verifier")).toBe(true);
    expect({ dispatcherWakes: env.dispatcherWakes(), hasNote: env.notes.has(plannerNoteId) }).toStrictEqual({
      dispatcherWakes: ONE,
      hasNote: true,
    });

    planAct(env, { concerns: "", kind: "validate", rev: ONE, verdict: "ready" }, VERIFIER_BY);
    emitFinishedRun(env, { role: "verifier", tag: "verifier-001" });
    env.router.drain();
    expect(planSummary(env)).toStrictEqual({ judgeWakes: ZERO, status: "pending_approval" });
  });
});

it("queues implementer, reviewer, and closes plan mechanically (INV-027)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    approveAndHandOver(env);
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([{ role: "implementer", stepKey: "step-a" }]);

    const baseVersion = firstStepVersion(env);
    completeImplementation(env, baseVersion);
    expect(env.router.onPlanWrite(PLAN).queued).toStrictEqual([{ role: "reviewer", stepKey: "step-a" }]);

    completeReviewAndMerge(env, baseVersion);
    expect(env.router.onPlanWrite(PLAN).applied).toStrictEqual(["close"]);
    expect(planSummary(env)).toStrictEqual({ judgeWakes: ZERO, status: "closed" });
  });
});

it("wakes judge on failed and concern runs without posting notes (PRG-005)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    emitFinishedRun(env, { concern: "process exited", outcome: "failed", role: "planner", tag: "failed-00001" });
    emitFinishedRun(env, { concern: "need clarification", outcome: "concern", role: "planner", tag: "concern-0001" });
    env.router.drain();
    expect(env.judgeWakes()).toStrictEqual([CARD, CARD]);
    expect(env.notes.size).toBe(ZERO);
    expect(routerDispositionOutcomes(env)).toStrictEqual(["handed_to_judge", "handed_to_judge"]);
  });
});

it("wakes judge on not_ready validation and planner open question (PRG-005)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    saveInitialDraft(env);
    planAct(env, { concerns: "missing test", kind: "validate", rev: ONE, verdict: "not_ready" }, VERIFIER_BY);
    emitFinishedRun(env, { role: "verifier", tag: "notready-001" });
    env.router.drain();
    expect(env.judgeWakes()).toHaveLength(ONE);

    planAct(
      env,
      { kind: "question", options: ["A", "B"], text: "Which option?" },
      { kind: "judge", sessionId: PLANNER_SESSION },
    );
    emitFinishedRun(env, { role: "planner", tag: "openq-000001" });
    env.router.drain();
    expect(env.judgeWakes()).toHaveLength(TWO);
    expect(routerDispositionOutcomes(env)).toStrictEqual(["handed_to_judge", "handed_to_judge"]);
  });
});
