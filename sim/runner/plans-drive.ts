import { AGENT, JUDGE, OWNER, REVIEWER, ROUTER, driveStore, planId, resumeInFlight } from "./plans-oracle.ts";
import {
  AT,
  CARD,
  DRAFT_A,
  HALF,
  ONE,
  PLAN,
  SUBMIT_STEP,
  ZERO,
  act,
  answeredQuestions,
  answersReadOf,
  openPlan,
  stepByKey,
} from "./plans-fixture.ts";
import type { NextAction, PlanId, PlanStore, PlanView, StepStatus } from "../../modules/plans/index.ts";
import type { StepEntry, StepMove } from "./plans-fixture.ts";
import { RACE_OPS } from "./plans-races.ts";
import type { SeedState } from "./plans-state.ts";
import { checkInvariants } from "./plans-invariants.ts";
import { lifecycleFromReader } from "./plans-db.ts";
import { runsSnapshot } from "./plans-storage.ts";

const DRIVE_LIMIT = 80;
const ID_WIDTH = 4;

type DriveStore = ReturnType<typeof driveStore>;

interface DriveContext {
  readonly driven: DriveStore;
  readonly store: PlanStore;
  readonly state: Readonly<SeedState>;
}

interface DriveRequest {
  readonly action: NextAction;
  readonly context: DriveContext;
  readonly view: PlanView;
}

interface StepRecipe {
  readonly first: StepMove;
  readonly follow?: StepMove & { readonly status: StepStatus };
}

const SUBMIT_AFTER = { action: SUBMIT_STEP, by: AGENT, status: "in_progress" } as const;

function isClosed(context: DriveContext, id: PlanId): boolean {
  const plan = context.store.load(id);
  if (plan === null) {
    return false;
  }
  return plan.status === "closed";
}

function step({ context: { driven }, view }: DriveRequest, entry: StepEntry, move: StepMove): void {
  driven.stepAct({
    action: move.action,
    at: AT,
    by: move.by,
    expectedVersion: entry.run.version,
    key: entry.def.key,
    planId: view.plan.id,
  });
}

function followStep(request: DriveRequest, follow: NonNullable<StepRecipe["follow"]>, key: string | null): void {
  const refreshed = stepByKey(request.context.store.view(CARD), key);
  if (refreshed !== null && refreshed.run.status === follow.status) {
    step(request, refreshed, follow);
  }
}

function driveStep(request: DriveRequest, recipe: StepRecipe): void {
  const key = request.action.stepKey ?? null;
  const entry = stepByKey(request.view, key);
  if (entry === null) {
    return;
  }
  step(request, entry, recipe.first);
  if (recipe.follow) {
    followStep(request, recipe.follow, key);
  }
}

function driveSave({ context: { driven }, view }: DriveRequest): void {
  driven.save({
    answersRead: answersReadOf(view),
    at: AT,
    baseRev: view.plan.currentRev,
    by: JUDGE,
    draft: { body: `Drive rev ${String(view.plan.currentRev + ONE)}`, steps: DRAFT_A.steps },
    incorporates: answeredQuestions(view),
    planId: view.plan.id,
  });
}

const DRIVE_ACTIONS = {
  answer_question: ({ action, context: { driven }, view }): void => {
    act(driven, { action: { answer: "a", kind: "answer", number: action.question ?? ONE }, by: OWNER }, view.plan.id);
  },
  approve: ({ context: { driven }, view }): void => {
    act(driven, { action: { kind: "approve", rev: view.plan.currentRev }, by: OWNER }, view.plan.id);
  },
  close: ({ context: { driven }, view }): void => {
    act(driven, { action: { kind: "close" }, by: ROUTER }, view.plan.id);
  },
  decide_escalation: ({ context: { driven }, view }): void => {
    act(driven, { action: { decision: "submit", kind: "decide_escalation" }, by: OWNER }, view.plan.id);
  },
  hand_over: ({ context: { driven }, view }): void => {
    act(driven, { action: { kind: "hand_over", rev: view.plan.approvedRev ?? ZERO }, by: OWNER }, view.plan.id);
  },
  implement: (request): void => {
    driveStep(request, { first: { action: { kind: "start" }, by: AGENT }, follow: SUBMIT_AFTER });
  },
  merge: (request): void => {
    driveStep(request, { first: { action: { kind: "merged" }, by: ROUTER } });
  },
  plan: driveSave,
  review: (request): void => {
    driveStep(request, {
      first: { action: { kind: "review_start" }, by: REVIEWER },
      follow: { action: { kind: "approve_review" }, by: REVIEWER, status: "in_review" },
    });
  },
  revise: driveSave,
  rework: (request): void => {
    driveStep(request, { first: { action: { kind: "rework" }, by: AGENT }, follow: SUBMIT_AFTER });
  },
  step_failed: (request): void => {
    driveStep(request, { first: { action: { kind: "retry" }, by: OWNER }, follow: SUBMIT_AFTER });
  },
  submit: ({ context: { driven }, view }): void => {
    act(driven, { action: { kind: "submit" }, by: ROUTER }, view.plan.id);
  },
  verify: ({ context: { driven }, view }): void => {
    act(
      driven,
      { action: { concerns: "", kind: "validate", rev: view.plan.currentRev, verdict: "ready" }, by: REVIEWER },
      view.plan.id,
    );
  },
} satisfies Readonly<Record<NextAction["kind"], (request: DriveRequest) => void>>;

function reportStuck(context: DriveContext): void {
  const stuck = context.store.view(CARD);
  const prefix = "drive to closed did not finish:";
  if (stuck === null) {
    context.state.note("PRG-004", `${prefix} status=undefined actions=undefined steps=undefined`);
    return;
  }
  context.state.note(
    "PRG-004",
    `${prefix} status=${stuck.plan.status} actions=${JSON.stringify(stuck.actions)} steps=${JSON.stringify(stuck.steps.map((entry) => entry.run))}`,
  );
}

function maybeRace(state: Readonly<SeedState>): void {
  if (state.rng.next() < HALF) {
    state.label("raceStep");
    RACE_OPS.raceStep(state);
    state.label("drive");
  }
}

function driveView(context: DriveContext, view: PlanView): boolean {
  const [action] = view.actions;
  if (action) {
    DRIVE_ACTIONS[action.kind]({ action, context, view });
  } else if (!resumeInFlight(context.driven, view.steps, view.plan.id)) {
    context.state.note("PRG-004", `no to-do action in status ${view.plan.status}`);
    return true;
  }
  return isClosed(context, view.plan.id);
}

function reopenForDrive(context: DriveContext, guard: number): PlanId {
  const id = planId(`plan-sim-d${String(guard).padStart(ID_WIDTH, "0")}`);
  openPlan(context.driven, id);
  return id;
}

function driveOnce(context: DriveContext, id: PlanId, guard: number): PlanId | null {
  maybeRace(context.state);
  const view = context.store.view(CARD);
  if (view === null) {
    if (isClosed(context, id)) {
      return null;
    }
    return reopenForDrive(context, guard);
  }
  if (driveView(context, view)) {
    return null;
  }
  return view.plan.id;
}

function runDrive(context: DriveContext): void {
  let id = PLAN;
  for (let guard = ONE; guard <= DRIVE_LIMIT; guard += ONE) {
    const next = driveOnce(context, id, guard);
    if (next === null) {
      return;
    }
    id = next;
  }
  reportStuck(context);
}

function driveToClosed(state: Readonly<SeedState>): void {
  state.label("drive");
  const { store } = state.pickStore();
  const driven = driveStore(store, {
    check: (before, beforeRuns, op) => {
      checkInvariants(state, { before, beforeRuns }, op);
    },
    note: state.note,
    readState: () => lifecycleFromReader(state.reader, store.openPlanFor(CARD)),
    runsSnapshot: () => runsSnapshot(state.reader),
  });
  runDrive({ driven, state, store });
}

export { driveToClosed };
