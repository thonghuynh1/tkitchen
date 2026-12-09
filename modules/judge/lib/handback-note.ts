import type { JudgeMove } from "./contract.ts";
import { isChatMove } from "./moves.ts";

const TOP_LEVEL_TO = 0;
const NO_MOVES = 0;

const ACTIONS: Readonly<Record<string, string>> = {
  answer: "recorded an answer",
  instruct: "sent the implementer new instructions",
  plan: "queued a planner",
  question: "asked a question",
  replan: "queued a new plan draft",
  revise: "queued a plan revision",
  rework: "sent the step back for rework",
};

interface HandbackFacts {
  readonly meta: {
    readonly concern: string | null;
    readonly outcome: string;
    readonly role: string;
    readonly stepKey: string | null;
  };
}

function outcomePhrase(outcome: string): string {
  if (outcome === "failed") {
    return "failed";
  }
  if (outcome === "concern") {
    return "raised a concern";
  }
  return "finished with something to act on";
}

function describeHandback(trigger: HandbackFacts): string {
  const { concern, outcome, role, stepKey } = trigger.meta;
  let subject = `The ${role} run`;
  if (stepKey !== null) {
    subject = `${subject} on step ${stepKey}`;
  }
  const phrase = `${subject} ${outcomePhrase(outcome)}`;
  if (concern === null) {
    return phrase;
  }
  return `${phrase} (${concern})`;
}

function handbackNote(triggers: readonly HandbackFacts[], moves: readonly JudgeMove[]): string {
  const found = triggers.map((trigger) => describeHandback(trigger)).join(". ");
  const actions = [
    ...new Set(moves.filter((move) => !isChatMove(move)).map((move) => ACTIONS[move.kind] ?? move.kind)),
  ];
  if (actions.length === NO_MOVES) {
    return `${found}.`;
  }
  return `${found}. I ${actions.join(", ")}.`;
}

function withVisibleNote(moves: readonly JudgeMove[], triggers: readonly HandbackFacts[]): readonly JudgeMove[] {
  if (triggers.length === NO_MOVES || moves.some((move) => isChatMove(move))) {
    return moves;
  }
  return [{ kind: "reply", text: handbackNote(triggers, moves), to: TOP_LEVEL_TO }, ...moves];
}

export { withVisibleNote };
