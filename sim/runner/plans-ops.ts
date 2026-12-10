import { AGENT, JUDGE, OWNER, REVIEWER, ROUTER, guardStore } from "./plans-oracle.ts";
import {
  AT,
  CARD,
  DRAFT_A,
  DRAFT_B,
  HALF,
  ONE,
  PLAN,
  SUBMIT_STEP,
  ZERO,
  act,
  answeredQuestions,
  answersReadOf,
  openPlan,
} from "./plans-fixture.ts";
import type { Plan, PlanStore, PlanView } from "../../modules/plans/index.ts";
import type { SeedState } from "./plans-state.ts";
import type { StepMove } from "./plans-fixture.ts";
import { lifecycleFromReader } from "./plans-db.ts";

const VALID_READY_RATE = 0.7;
const STALE_STEP_RATE = 0.25;
const STALE_REVISION = 99;
const STALE_VERSION_DELTA = 99;

interface OpContext {
  readonly guarded: Pick<PlanStore, "act" | "stepAct">;
  readonly loaded: Plan | null;
  readonly markStale: () => void;
  readonly rng: Readonly<SeedState["rng"]>;
  readonly store: PlanStore;
  readonly view: PlanView | null;
}

type StoreOp = (context: OpContext) => void;

function prepareOp(state: Readonly<SeedState>, store: PlanStore, markStale: () => void): OpContext {
  const loaded = store.load(PLAN);
  const view = store.view(CARD);
  const guarded = guardStore(store, () => lifecycleFromReader(state.reader, loaded), state.note);
  return { guarded, loaded, markStale, rng: state.rng, store, view };
}

function freshSave({ loaded, rng, store, view }: OpContext): void {
  if (loaded === null) {
    return;
  }
  let draft = DRAFT_B;
  if (rng.next() < HALF) {
    draft = DRAFT_A;
  }
  store.save({
    answersRead: answersReadOf(view),
    at: AT,
    baseRev: loaded.currentRev,
    by: JUDGE,
    draft,
    incorporates: answeredQuestions(view),
    planId: PLAN,
  });
}

function staleSave({ loaded, store }: OpContext): void {
  if (loaded === null) {
    return;
  }
  let baseRev = STALE_REVISION;
  if (loaded.currentRev > ZERO) {
    baseRev = ZERO;
  }
  store.save({ at: AT, baseRev, by: JUDGE, draft: DRAFT_B, incorporates: [], planId: PLAN });
}

function currentRevision(plan: Plan | null): number {
  if (plan === null) {
    return ZERO;
  }
  return plan.currentRev;
}

function approvedRevision(plan: Plan | null): number {
  if (plan === null) {
    return ZERO;
  }
  return plan.approvedRev ?? ZERO;
}

function validate({ guarded, loaded, rng }: OpContext): void {
  const rev = currentRevision(loaded);
  let findings: readonly { readonly level: "blocker"; readonly text: string }[] = [
    { level: "blocker", text: "sim blocker" },
  ];
  if (rng.next() < VALID_READY_RATE) {
    findings = [];
  }
  act(guarded, { action: { findings, kind: "validate", rev }, by: REVIEWER });
}

function expectedVersion(context: OpContext, version: number): number {
  if (context.rng.next() < STALE_STEP_RATE) {
    context.markStale();
    return version + STALE_VERSION_DELTA;
  }
  return version;
}

function step(context: OpContext, move: StepMove): void {
  const { guarded, rng, view } = context;
  if (view === null) {
    return;
  }
  const entry = view.steps[rng.nextInt(Math.max(view.steps.length, ONE))];
  if (!entry) {
    return;
  }
  guarded.stepAct({
    action: move.action,
    at: AT,
    by: move.by,
    expectedVersion: expectedVersion(context, entry.run.version),
    key: entry.def.key,
    planId: PLAN,
  });
}

const NORMAL_OPS = {
  answer: ({ guarded }): void => {
    act(guarded, { action: { answer: "a", kind: "answer", number: ONE }, by: OWNER });
  },
  approve: ({ guarded, loaded }): void => {
    act(guarded, { action: { kind: "approve", rev: currentRevision(loaded) }, by: OWNER });
  },
  closeOwner: ({ guarded }): void => {
    act(guarded, { action: { kind: "close" }, by: OWNER });
  },
  closeRouter: ({ guarded }): void => {
    act(guarded, { action: { kind: "close" }, by: ROUTER });
  },
  decide: ({ guarded }): void => {
    act(guarded, { action: { decision: "revise", kind: "decide_escalation" }, by: OWNER });
  },
  forceSubmit: ({ guarded }): void => {
    act(guarded, { action: { kind: "force_submit" }, by: OWNER });
  },
  handOver: ({ guarded, loaded }): void => {
    act(guarded, { action: { kind: "hand_over", rev: approvedRevision(loaded) }, by: OWNER });
  },
  open: ({ store }): void => {
    openPlan(store, PLAN);
  },
  question: ({ guarded }): void => {
    act(guarded, { action: { kind: "question", options: ["a"], text: "Which?" }, by: JUDGE });
  },
  reject: ({ guarded, loaded }): void => {
    act(guarded, { action: { kind: "reject", rev: currentRevision(loaded) }, by: OWNER });
  },
  saveFresh: freshSave,
  saveStale: staleSave,
  skip: ({ guarded }): void => {
    act(guarded, { action: { kind: "skip", reason: "sim" }, by: OWNER });
  },
  stepFail: (context): void => {
    step(context, { action: { kind: "fail" }, by: AGENT });
  },
  stepFeedback: (context): void => {
    step(context, { action: { kind: "feedback" }, by: ROUTER });
  },
  stepMerged: (context): void => {
    step(context, { action: { kind: "merged" }, by: ROUTER });
  },
  stepRelease: (context): void => {
    step(context, { action: { kind: "release" }, by: AGENT });
  },
  stepRetry: (context): void => {
    step(context, { action: { kind: "retry" }, by: OWNER });
  },
  stepReview: (context): void => {
    step(context, { action: { kind: "review_start" }, by: REVIEWER });
  },
  stepRework: (context): void => {
    step(context, { action: { kind: "rework" }, by: AGENT });
  },
  stepStart: (context): void => {
    step(context, { action: { kind: "start" }, by: AGENT });
  },
  stepSubmit: (context): void => {
    step(context, { action: SUBMIT_STEP, by: AGENT });
  },
  stepVerdict: (context): void => {
    step(context, { action: { kind: "approve_review" }, by: REVIEWER });
  },
  submit: ({ guarded }): void => {
    act(guarded, { action: { kind: "submit" }, by: ROUTER });
  },
  validate,
} satisfies Readonly<Record<string, StoreOp>>;

export { NORMAL_OPS, prepareOp };
