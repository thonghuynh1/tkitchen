import type { Actor, NextAction, PlanCommand, PlanLifecycle } from "../index.ts";
import { JUDGE, ONE, OWNER, ROUTER, ZERO } from "./brain-agreement-actors.ts";
import { checkMoves, isLegal, actorFor as moveActorFor, nextActions } from "../index.ts";
import { isTodoMove, listedMoves } from "./listed-moves.ts";

type MoveChecks = Parameters<typeof checkMoves>;

type Note = (label: string) => void;
interface WorkMove {
  readonly actor: Actor;
  readonly command: PlanCommand;
  readonly move: MoveChecks[typeof ONE][number];
  readonly taker: "judge" | "router";
}

function actorFor(takenBy: NextAction["takenBy"]): Actor {
  if (takenBy === "person") {
    return OWNER;
  }
  if (takenBy === "router") {
    return ROUTER;
  }
  return JUDGE;
}

type StepTodo = "implement" | "review" | "rework" | "merge" | "step_failed";
const STEP_TODOS: ReadonlySet<string> = new Set<StepTodo>(["implement", "review", "rework", "merge", "step_failed"]);

function isStepTodo(kind: NextAction["kind"]): kind is StepTodo {
  return STEP_TODOS.has(kind);
}

function otherTodoCommand(
  kind: Exclude<NextAction["kind"], "answer_question" | "approve" | "hand_over">,
  stepKey: string,
): PlanCommand {
  if (isStepTodo(kind)) {
    return { kind, stepKey };
  }
  return { kind };
}

function nextCommand(
  state: PlanLifecycle,
  kind: Exclude<NextAction["kind"], "answer_question">,
  stepKey: string,
): PlanCommand {
  if (kind === "approve") {
    return { kind, rev: state.plan.currentRev };
  }
  if (kind === "hand_over") {
    return { kind, rev: state.plan.approvedRev ?? ZERO };
  }
  return otherTodoCommand(kind, stepKey);
}

function todoCommand(state: PlanLifecycle, action: NextAction): PlanCommand {
  if (action.kind === "answer_question") {
    return { kind: action.kind, question: action.question ?? ONE };
  }
  return nextCommand(state, action.kind, action.stepKey ?? "");
}

function checkTodos(state: PlanLifecycle, note: Note): void {
  for (const action of nextActions(state)) {
    const command = todoCommand(state, action);
    if (!isLegal(state, command, actorFor(action.takenBy)).ok) {
      note(`todo ${action.kind} not legal`);
    }
  }
}

function stepWorkMoves(stepKey: string): readonly WorkMove[] {
  return [
    {
      actor: ROUTER,
      command: { kind: "implement", stepKey },
      move: { kind: "implement", stepKey },
      taker: "router",
    },
    {
      actor: ROUTER,
      command: { kind: "review", stepKey },
      move: { kind: "review", stepKey },
      taker: "router",
    },
    {
      actor: JUDGE,
      command: { kind: "rework", stepKey },
      move: { kind: "rework", stepKey },
      taker: "judge",
    },
    {
      actor: JUDGE,
      command: { kind: "instruct", stepKey },
      move: { kind: "instruct", stepKey },
      taker: "judge",
    },
  ];
}

function allWorkMoves(state: PlanLifecycle): readonly WorkMove[] {
  return [
    { actor: JUDGE, command: { kind: "plan" }, move: { kind: "plan" }, taker: "judge" },
    { actor: JUDGE, command: { kind: "revise" }, move: { kind: "revise" }, taker: "judge" },
    { actor: ROUTER, command: { kind: "verify" }, move: { kind: "verify" }, taker: "router" },
    ...state.handedSteps.flatMap((def) => stepWorkMoves(def.key)),
  ];
}

function checkListedMoves(state: PlanLifecycle, note: Note): void {
  const todo = nextActions(state);
  for (const entry of listedMoves(state)) {
    if (checkMoves(state, [entry.move], () => moveActorFor(entry.taker)).ok !== isTodoMove(todo, entry)) {
      note(`move ${entry.move.kind} by ${entry.taker} disagrees with the to-do list`);
    }
  }
}

function checkWorkMoves(state: PlanLifecycle, note: Note): void {
  checkListedMoves(state, note);
  for (const row of allWorkMoves(state)) {
    const viaMoves = checkMoves(state, [row.move], () => moveActorFor(row.taker)).ok;
    const viaLegal = isLegal(state, row.command, row.actor).ok;
    if (viaMoves !== viaLegal) {
      note(`work move ${row.move.kind} moves=${String(viaMoves)} legal=${String(viaLegal)}`);
    }
  }
}

export { checkTodos, checkWorkMoves };
