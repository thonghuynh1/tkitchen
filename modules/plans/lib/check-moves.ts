import type { Actor, PlanAction, PlanState, StepRun } from "./contract.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import { no, ok } from "./check-moves-trials.ts";
import type { LegalOutcome } from "./check-moves-trials.ts";
import type { PlanCommand } from "./check-moves-legality.ts";
import { applyPlanAction } from "./plan-moves.ts";
import { applyStepAction } from "./step-moves.ts";
import { isLegal } from "./check-moves-legality.ts";
import { isOpenQuestion } from "./questions.ts";
import { nextActions } from "./next-actions.ts";

type PlanMoveKind =
  | "plan"
  | "revise"
  | "replan"
  | "decide_escalation"
  | "instruct"
  | "rework"
  | "question"
  | "answer"
  | "verify"
  | "submit"
  | "implement"
  | "review"
  | "merged"
  | "close"
  | "unpause";

interface PlanMove {
  readonly decision?: "revise" | "submit";
  readonly kind: PlanMoveKind;
  readonly question?: number;
  readonly stepKey?: string;
}

type Taker = "router" | "judge";
type MoveActor = Extract<Actor, { readonly kind: Taker }>;
type MoveCommand = (state: PlanState, move: PlanMove) => PlanCommand | null;
type Simulation = (state: PlanState, move: PlanMove, actor: Actor) => PlanState;

const AT = "";
const JUDGE_SESSION = "plansjudgemovesession";
const JUDGE_GITHUB_ID = 1;
const QUESTION_OPTIONS: readonly string[] = ["a"];
const QUESTION_TEXT = "question";
const ZERO = 0;

const OTHER_TAKER: Readonly<Record<Taker, Taker>> = { judge: "router", router: "judge" };
const MOVE_TAKERS: Readonly<Record<PlanMoveKind, Taker>> = {
  answer: "judge",
  close: "router",
  decide_escalation: "judge",
  implement: "router",
  instruct: "judge",
  merged: "router",
  plan: "judge",
  question: "judge",
  replan: "judge",
  review: "router",
  revise: "judge",
  rework: "judge",
  submit: "router",
  unpause: "judge",
  verify: "router",
};

const LISTED_KINDS = new Set<PlanMoveKind>([
  "plan",
  "revise",
  "rework",
  "verify",
  "submit",
  "implement",
  "review",
  "merged",
  "close",
]);

function judgeActor(): Extract<Actor, { readonly kind: "judge" }> {
  if (!isSessionId(JUDGE_SESSION)) {
    throw new Error("bad judge session in check-moves");
  }
  return { kind: "judge", onBehalfOf: userIdFromGithub(JUDGE_GITHUB_ID), sessionId: JUDGE_SESSION };
}

function actorFor(taker: Taker): MoveActor {
  if (taker === "router") {
    return { kind: "router" };
  }
  return judgeActor();
}

function runOf(state: PlanState, stepKey: string): StepRun | null {
  return state.stepRuns.find((item) => item.key === stepKey) ?? null;
}

function questionNumber(state: PlanState, move: PlanMove): number | null {
  if (typeof move.question === "number") {
    return move.question;
  }
  const open = state.questions.find(isOpenQuestion);
  if (open) {
    return open.number;
  }
  return null;
}

function answerCommand(state: PlanState, move: PlanMove): PlanCommand | null {
  const number = questionNumber(state, move);
  if (number === null) {
    return null;
  }
  return { kind: "answer", question: number };
}

function targetedCommand(kind: "implement" | "instruct" | "review" | "rework", move: PlanMove): PlanCommand | null {
  if (typeof move.stepKey !== "string") {
    return null;
  }
  return { kind, stepKey: move.stepKey };
}

function versionOf(run: StepRun | null): number {
  if (!run) {
    return ZERO;
  }
  return run.version;
}

function mergedCommand(state: PlanState, move: PlanMove): PlanCommand | null {
  if (typeof move.stepKey !== "string") {
    return null;
  }
  return { expectedVersion: versionOf(runOf(state, move.stepKey)), kind: "merged", stepKey: move.stepKey };
}

const COMMANDS: Readonly<Record<PlanMoveKind, MoveCommand>> = {
  answer: answerCommand,
  close: () => ({ kind: "close" }),
  decide_escalation: (_state, move) => ({ decision: move.decision ?? "revise", kind: "decide_escalation" }),
  implement: (_state, move) => targetedCommand("implement", move),
  instruct: (_state, move) => targetedCommand("instruct", move),
  merged: mergedCommand,
  plan: () => ({ kind: "plan" }),
  question: () => ({ kind: "question", options: QUESTION_OPTIONS, text: QUESTION_TEXT }),
  replan: () => ({ kind: "replan" }),
  review: (_state, move) => targetedCommand("review", move),
  revise: () => ({ kind: "revise" }),
  rework: (_state, move) => targetedCommand("rework", move),
  submit: () => ({ kind: "submit" }),
  unpause: () => ({ kind: "unpause" }),
  verify: () => ({ kind: "verify" }),
};

function direct(state: PlanState, action: PlanAction, by: Actor): PlanState {
  const outcome = applyPlanAction(state, { action, at: AT, by });
  if (outcome.kind === "done") {
    return outcome.next;
  }
  return state;
}

function simulateReplan(state: PlanState): PlanState {
  return {
    currentWrittenBySession: null,
    decisions: [],
    handedSteps: [],
    plan: {
      ...state.plan,
      approvedRev: null,
      currentHash: null,
      currentRev: ZERO,
      endedAt: null,
      handedOverRev: null,
      revision: null,
      skipReason: null,
      status: "draft",
    },
    questions: [],
    stepRuns: [],
    validations: [],
  };
}

function simulateMerged(state: PlanState, move: PlanMove): PlanState {
  if (typeof move.stepKey !== "string") {
    return state;
  }
  const run = runOf(state, move.stepKey);
  if (!run) {
    return state;
  }
  const outcome = applyStepAction(state, {
    action: { kind: "merged" },
    by: { kind: "router" },
    expectedVersion: run.version,
    key: move.stepKey,
  });
  if (outcome.kind === "done") {
    return outcome.next;
  }
  return state;
}

function simulateAnswer(state: PlanState, move: PlanMove, actor: Actor): PlanState {
  const number = questionNumber(state, move);
  if (number === null) {
    return state;
  }
  return direct(state, { answer: "answer", kind: "answer", number }, actor);
}

const SIMULATIONS: Readonly<Partial<Record<PlanMoveKind, Simulation>>> = {
  answer: simulateAnswer,
  close: (state, _move, actor) => direct(state, { kind: "close" }, actor),
  decide_escalation: (state, move, actor) =>
    direct(state, { decision: move.decision ?? "revise", kind: "decide_escalation" }, actor),
  merged: (state, move) => simulateMerged(state, move),
  question: (state, _move, actor) =>
    direct(state, { kind: "question", options: QUESTION_OPTIONS, text: QUESTION_TEXT }, actor),
  replan: (state) => simulateReplan(state),
  submit: (state, _move, actor) => direct(state, { kind: "submit" }, actor),
};

function simulate(state: PlanState, move: PlanMove, actor: Actor): PlanState {
  const simulation = SIMULATIONS[move.kind];
  if (!simulation) {
    return state;
  }
  return simulation(state, move, actor);
}

function listedKind(kind: PlanMoveKind): string {
  if (kind === "merged") {
    return "merge";
  }
  return kind;
}

function isListed(state: PlanState, move: PlanMove, taker: Taker): boolean {
  if (!LISTED_KINDS.has(move.kind)) {
    return true;
  }
  const kind = listedKind(move.kind);
  return nextActions(state).some(
    (action) =>
      action.kind === kind && action.stepKey === move.stepKey && (kind === "merge" || action.takenBy === taker),
  );
}

function checkMoveWithTaker(state: PlanState, move: PlanMove, actor: MoveActor): LegalOutcome {
  const taker = actor.kind;
  if (MOVE_TAKERS[move.kind] !== taker) {
    return no(`${move.kind} is a ${OTHER_TAKER[taker]} move, not a ${taker} move`);
  }
  const command = COMMANDS[move.kind](state, move);
  if (!command) {
    return no(`${move.kind} needs a target`);
  }
  const legal = isLegal(state, command, actor);
  if (!legal.ok || isListed(state, move, taker)) {
    return legal;
  }
  return no(`${move.kind} is not on the to-do list`);
}

function checkMove(state: PlanState, move: PlanMove, actor: Actor): LegalOutcome {
  if (actor.kind !== "router" && actor.kind !== "judge") {
    return no(`${move.kind} requires a router or judge actor`);
  }
  return checkMoveWithTaker(state, move, actor);
}

function checkMoves<Move extends PlanMove>(
  state: PlanState,
  moves: readonly Move[],
  actorOf: (move: Move) => Actor,
): LegalOutcome {
  let current = state;
  for (const move of moves) {
    const actor = actorOf(move);
    const legal = checkMove(current, move, actor);
    if (!legal.ok) {
      return legal;
    }
    current = simulate(current, move, actor);
  }
  return ok();
}

export type { PlanMove, PlanMoveKind };
export type { PlanCommand } from "./check-moves-legality.ts";
export type { LegalOutcome } from "./check-moves-trials.ts";
export { actorFor, checkMoves };
export { isLegal } from "./check-moves-legality.ts";
