import type { Clock, Scheduler } from "../../platform/index.ts";
import type { PlanDraft, PlanId } from "../../plans/index.ts";
import { PlanRouter, routerNoteId } from "../index.ts";
import { expect, it } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { SessionId } from "../../identities/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { runFinishedTrigger } from "../../triggers/index.ts";

const { mkdtemp, rm } = process.getBuiltinModule("node:fs/promises");
const { tmpdir } = process.getBuiltinModule("node:os");
const path = process.getBuiltinModule("node:path");

const AT = "2026-12-08T00:00:00.000Z";
const CLOCK_STEP_MS = 1000;
const RM_MAX_RETRIES = 10;
const RM_RETRY_DELAY_MS = 50;
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FOUR = 4;

const DRAFT: PlanDraft = {
  body: "Slice 5 plan",
  steps: [{ dependsOn: [], key: "step-a", repo: null, substeps: ["do it"], title: "Step A" }],
};

function requireId<Id extends string>(raw: string, guard: (value: string) => value is Id): Id {
  if (!guard(raw)) {
    throw new Error(`bad id: ${raw}`);
  }
  return raw;
}

const OWNER = userIdFromGithub(ONE);
const CARD: CardId = requireId("card-plan-router-01", isCardId);
const PLAN: PlanId = requireId("plan-router-0001", isPlanId);
const PLANNER_SESSION: SessionId = requireId("plannersession01", isSessionId);
const VERIFIER_SESSION: SessionId = requireId("verifiersession1", isSessionId);
const IMPL_SESSION: SessionId = requireId("implsession00001", isSessionId);
const REVIEW_SESSION: SessionId = requireId("reviewsession001", isSessionId);
const VERIFIER_BY = { kind: "agent", sessionId: VERIFIER_SESSION } as const;
const OWNER_BY = { id: OWNER, kind: "owner" } as const;
const SCHEDULER: Scheduler = {
  sleep: async (): Promise<void> => {
    await Promise.resolve();
  },
};

type PlanActInput = Parameters<SqlitePlanStore["act"]>[typeof ZERO];
type StepActInput = Parameters<SqlitePlanStore["stepAct"]>[typeof ZERO];

interface RouterEnv {
  readonly dispatcherWakes: () => number;
  readonly judgeWakes: () => readonly CardId[];
  readonly kitchen: Readonly<KitchenStore>;
  readonly notes: ReadonlyMap<ChatEntryId, string>;
  readonly plans: Readonly<SqlitePlanStore>;
  readonly router: Readonly<PlanRouter>;
}

interface FinishedRunSpec {
  readonly concern?: string | null;
  readonly outcome?: "clean" | "concern" | "failed";
  readonly role: "planner" | "verifier" | "implementer" | "reviewer";
  readonly tag: string;
}

function makeClock(): Clock {
  let ms = Date.parse(AT);
  return {
    now: (): Date => {
      ms += CLOCK_STEP_MS;
      return new Date(ms);
    },
  };
}

function buildRouterEnv(dbPath: string): RouterEnv {
  const kitchen = new KitchenStore(dbPath);
  const plans = new SqlitePlanStore(dbPath);
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: PLAN, repo: null });
  const notes = new Map<ChatEntryId, string>();
  let dispatcherWakeCount = ZERO;
  const judgeWakeCards: CardId[] = [];
  const router = new PlanRouter({
    clock: makeClock(),
    notes: {
      post: (input): void => {
        notes.set(input.id, input.text);
      },
    },
    plans,
    scheduler: SCHEDULER,
    triggers: kitchen,
    wakeDispatcher: (): void => {
      dispatcherWakeCount += ONE;
    },
    wakeJudge: (cardId): void => {
      judgeWakeCards.push(cardId);
    },
  });
  return {
    dispatcherWakes: (): number => dispatcherWakeCount,
    judgeWakes: (): readonly CardId[] => judgeWakeCards,
    kitchen,
    notes,
    plans,
    router,
  };
}

async function withRouterEnv(run: (env: RouterEnv) => void): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "tkitchen-plan-router-"));
  const env = buildRouterEnv(path.join(dir, "kitchen.db"));
  try {
    run(env);
  } finally {
    env.plans.close();
    env.kitchen.close();
    await rm(dir, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
  }
}

function emitFinishedRun(env: RouterEnv, spec: FinishedRunSpec): ChatEntryId {
  const runId = requireId(`run-${spec.tag}`, isRunId);
  env.kitchen.insertEvent(
    runFinishedTrigger({
      at: AT,
      cardId: CARD,
      concern: spec.concern ?? null,
      machine: "host-a",
      outcome: spec.outcome ?? "clean",
      planId: PLAN,
      role: spec.role,
      runId,
      stepKey: null,
      workId: requireId(`work-${spec.tag}`, isWorkId),
    }),
  );
  return routerNoteId(runId);
}

function saveInitialDraft(env: RouterEnv): void {
  env.plans.save({
    at: AT,
    baseRev: ZERO,
    by: { kind: "agent", sessionId: PLANNER_SESSION },
    draft: DRAFT,
    incorporates: [],
    planId: PLAN,
  });
}

function planAct(env: RouterEnv, action: PlanActInput["action"], by: PlanActInput["by"]): void {
  env.plans.act({ action, at: AT, by, planId: PLAN });
}

function planSummary(env: RouterEnv): { readonly judgeWakes: number; readonly status: string | null } {
  const plan = env.plans.load(PLAN);
  if (plan === null) {
    return { judgeWakes: env.judgeWakes().length, status: null };
  }
  return { judgeWakes: env.judgeWakes().length, status: plan.status };
}

function firstStepVersion(env: RouterEnv): number {
  const state = env.plans.loadState(PLAN);
  if (state === null) {
    return ZERO;
  }
  const firstStep = state.stepRuns.at(ZERO);
  if (firstStep) {
    return firstStep.version;
  }
  return ZERO;
}

function approveAndHandOver(env: RouterEnv): void {
  saveInitialDraft(env);
  planAct(env, { concerns: "", kind: "validate", rev: ONE, verdict: "ready" }, VERIFIER_BY);
  env.router.onPlanWrite(PLAN);
  planAct(env, { kind: "approve", rev: ONE }, OWNER_BY);
  planAct(env, { kind: "hand_over", rev: ONE }, OWNER_BY);
}

function stepAct(
  env: RouterEnv,
  spec: { readonly action: StepActInput["action"]; readonly by: StepActInput["by"]; readonly expectedVersion: number },
): void {
  env.plans.stepAct({
    action: spec.action,
    at: AT,
    by: spec.by,
    expectedVersion: spec.expectedVersion,
    key: "step-a",
    planId: PLAN,
  });
}

function completeImplementation(env: RouterEnv, baseVersion: number): void {
  const by = { kind: "agent" as const, sessionId: IMPL_SESSION };
  stepAct(env, { action: { kind: "start" }, by, expectedVersion: baseVersion });
  stepAct(env, {
    action: { kind: "submit_for_review", prUrl: "https://example.test/pr/1" },
    by,
    expectedVersion: baseVersion + ONE,
  });
}

function completeReviewAndMerge(env: RouterEnv, baseVersion: number): void {
  const by = { kind: "agent" as const, sessionId: REVIEW_SESSION };
  stepAct(env, { action: { kind: "review_start" }, by, expectedVersion: baseVersion + TWO });
  stepAct(env, { action: { kind: "approve_review" }, by, expectedVersion: baseVersion + THREE });
  stepAct(env, { action: { kind: "merged" }, by: { kind: "router" }, expectedVersion: baseVersion + FOUR });
}

function routerDispositionOutcomes(env: RouterEnv): string[] {
  const outcomes: string[] = [];
  for (const row of env.kitchen.listDispositions({ consumer: "router" })) {
    outcomes.push(row.outcome);
  }
  return outcomes;
}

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
