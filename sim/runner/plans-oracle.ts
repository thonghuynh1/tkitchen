import type {
  ActOutcome,
  Actor,
  PlanActInput,
  PlanAction,
  PlanCommand,
  PlanId,
  PlanLifecycle,
  PlanOpenInput,
  PlanSaveInput,
  PlanStore,
  PlanView,
  SaveOutcome,
  StepActInput,
  StepAction,
  StepRun,
} from "../../modules/plans/index.ts";
import { isLegal, isPlanId } from "../../modules/plans/index.ts";
import { isSessionId, userIdFromGithub } from "../../modules/identities/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { SessionId } from "../../modules/identities/index.ts";
import { isCardId } from "../../modules/cards/index.ts";

type NoteViolation = (invariant: string, detail: string) => void;

type DriveOp = "drive" | "saveFresh";

interface DriveHooks {
  readonly check: (before: string, beforeRuns: string, op: DriveOp) => void;
  readonly note: NoteViolation;
  readonly readState: () => PlanLifecycle | null;
  readonly snapshots: () => { readonly before: string; readonly beforeRuns: string };
}

interface Trial {
  readonly by: Actor;
  readonly command: PlanCommand;
  readonly outcome: ActOutcome;
  readonly state: PlanLifecycle;
}

const OWNER_GITHUB_ID = 1;
const AT = "2026-12-05T00:00:00.000Z";
const SUBMIT: StepAction = { kind: "submit_for_review", prUrl: "https://example.invalid/pr" };
const APPROVE: StepAction = { kind: "approve_review" };

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in sim");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in sim");
  }
  return value;
}

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in sim");
  }
  return value;
}

const OWNER: Actor = { id: userIdFromGithub(OWNER_GITHUB_ID), kind: "owner" };
const ROUTER: Actor = { kind: "router" };
const JUDGE: Actor = { kind: "judge", sessionId: sessionId("planssimjudge00001") };
const AGENT: Actor = { kind: "agent", sessionId: sessionId("planssimagent00001") };
const REVIEWER: Actor = { kind: "agent", sessionId: sessionId("planssimreview001") };

type RevisionAction = Extract<PlanAction, { readonly kind: "approve" | "reject" | "hand_over" | "validate" }>;

function isRevisionAction(action: PlanAction): action is RevisionAction {
  return "rev" in action;
}

function revisionCommand(action: RevisionAction): PlanCommand {
  if (action.kind === "validate") {
    return { kind: "verify", rev: action.rev };
  }
  return { kind: action.kind, rev: action.rev };
}

type DiscussionAction = Extract<PlanAction, { readonly kind: "answer" | "question" | "skip" }>;

function isDiscussionAction(action: PlanAction): action is DiscussionAction {
  return action.kind === "answer" || action.kind === "question" || action.kind === "skip";
}

function discussionCommand(action: DiscussionAction): PlanCommand {
  switch (action.kind) {
    case "answer": {
      return { kind: "answer", question: action.number };
    }
    case "question": {
      return { kind: "question", options: action.options, text: action.text };
    }
    case "skip": {
      return { kind: "skip", reason: action.reason };
    }
    default: {
      throw new Error("unexpected discussion action");
    }
  }
}

function commandOfAct(action: PlanAction): PlanCommand {
  if (isRevisionAction(action)) {
    return revisionCommand(action);
  }
  if (isDiscussionAction(action)) {
    return discussionCommand(action);
  }
  return { kind: action.kind };
}

function commandOfStep(input: StepActInput): PlanCommand {
  const step = { expectedVersion: input.expectedVersion, stepKey: input.key };
  if (input.action.kind === "submit_for_review") {
    return { ...step, kind: "submit_for_review", prUrl: input.action.prUrl };
  }
  return { ...step, kind: input.action.kind };
}

function disagrees(trial: Trial): boolean {
  return (trial.outcome.kind === "done") !== isLegal(trial.state, trial.command, trial.by).ok;
}

function checkAct(state: PlanLifecycle | null, input: PlanActInput, outcome: ActOutcome): string | null {
  if (state !== null && disagrees({ by: input.by, command: commandOfAct(input.action), outcome, state })) {
    return `act ${input.action.kind} by ${input.by.kind}: store ${outcome.kind} but isLegal disagrees`;
  }
  return null;
}

function checkStep(state: PlanLifecycle | null, input: StepActInput, outcome: ActOutcome): string | null {
  if (state === null || !state.stepRuns.some((run) => run.key === input.key)) {
    return null;
  }
  if (disagrees({ by: input.by, command: commandOfStep(input), outcome, state })) {
    return `stepAct ${input.action.kind} by ${input.by.kind}: store ${outcome.kind} but isLegal disagrees`;
  }
  return null;
}

function report(note: NoteViolation, finding: string | null): void {
  if (finding !== null) {
    note("INV-017", finding);
  }
}

function rowStrings(snapshot: string): string[] {
  const parsed: unknown = JSON.parse(snapshot);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.map((row) => JSON.stringify(row));
}

function finishingMove(run: StepRun): { action: StepAction; holder: string | null } | null {
  if (run.status === "in_progress") {
    return { action: SUBMIT, holder: run.session };
  }
  if (run.status === "in_review") {
    return { action: APPROVE, holder: run.reviewSession };
  }
  return null;
}

function guardStore(
  store: PlanStore,
  readState: () => PlanLifecycle | null,
  note: NoteViolation,
): Pick<PlanStore, "act" | "stepAct"> {
  return {
    act: (input: PlanActInput): ActOutcome => {
      const state = readState();
      const outcome = store.act(input);
      report(note, checkAct(state, input, outcome));
      return outcome;
    },
    stepAct: (input: StepActInput): ActOutcome => {
      const state = readState();
      const outcome = store.stepAct(input);
      report(note, checkStep(state, input, outcome));
      return outcome;
    },
  };
}

function checked<Value>(hooks: DriveHooks, op: DriveOp, run: () => Value): Value {
  const snapshots = hooks.snapshots();
  const value = run();
  hooks.check(snapshots.before, snapshots.beforeRuns, op);
  return value;
}

function driveStore(store: PlanStore, hooks: DriveHooks): Pick<PlanStore, "act" | "open" | "save" | "stepAct"> {
  const guarded = guardStore(store, hooks.readState, hooks.note);
  return {
    act: (input: PlanActInput): ActOutcome => checked(hooks, "drive", () => guarded.act(input)),
    open: (input: PlanOpenInput): ReturnType<PlanStore["open"]> => checked(hooks, "drive", () => store.open(input)),
    save: (input: PlanSaveInput): SaveOutcome => checked(hooks, "saveFresh", () => store.save(input)),
    stepAct: (input: StepActInput): ActOutcome => checked(hooks, "drive", () => guarded.stepAct(input)),
  };
}

function runsKept(before: string, after: string): boolean {
  const kept = new Set(rowStrings(after));
  return rowStrings(before).every((row) => kept.has(row));
}

function resumeInFlight(store: Pick<PlanStore, "stepAct">, steps: PlanView["steps"], plan: PlanId): boolean {
  for (const { def, run } of steps) {
    const move = finishingMove(run);
    if (move !== null && move.holder !== null) {
      const outcome = store.stepAct({
        action: move.action,
        at: AT,
        by: { kind: "agent", sessionId: sessionId(move.holder) },
        expectedVersion: run.version,
        key: def.key,
        planId: plan,
      });
      return outcome.kind === "done";
    }
  }
  return false;
}

export {
  AGENT,
  JUDGE,
  OWNER,
  REVIEWER,
  ROUTER,
  cardId,
  driveStore,
  guardStore,
  planId,
  resumeInFlight,
  runsKept,
  sessionId,
};
