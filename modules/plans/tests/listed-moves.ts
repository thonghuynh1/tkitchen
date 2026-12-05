import type { NextAction, PlanMove, PlanState } from "../index.ts";

export interface TakenMove {
  readonly move: PlanMove;
  readonly taker: "judge" | "router";
}

export function listedMoves(state: PlanState): TakenMove[] {
  const moves: TakenMove[] = [
    { move: { kind: "plan" }, taker: "judge" },
    { move: { kind: "revise" }, taker: "judge" },
    { move: { kind: "verify" }, taker: "router" },
    { move: { kind: "submit" }, taker: "router" },
    { move: { kind: "close" }, taker: "router" },
  ];
  for (const def of state.handedSteps) {
    moves.push(
      { move: { kind: "rework", stepKey: def.key }, taker: "judge" },
      { move: { kind: "implement", stepKey: def.key }, taker: "router" },
      { move: { kind: "review", stepKey: def.key }, taker: "router" },
      { move: { kind: "merged", stepKey: def.key }, taker: "router" },
    );
  }
  return moves;
}

export function isTodoMove(actions: readonly NextAction[], entry: TakenMove): boolean {
  let kind: string = entry.move.kind;
  if (entry.move.kind === "merged") {
    kind = "merge";
  }
  return actions.some(
    (action) =>
      action.kind === kind &&
      action.stepKey === entry.move.stepKey &&
      (kind === "merge" || action.takenBy === entry.taker),
  );
}
