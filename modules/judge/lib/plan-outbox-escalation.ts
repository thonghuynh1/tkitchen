import type { Actor, PlanState } from "../../plans/index.ts";
import type { IndexedPlanMove, ReplayPlanMovesInput } from "./plan-outbox-actions.ts";
import type { JudgePlanMove, JudgePlans } from "./contract.ts";
import {
  applyAnswerMove,
  applyQuestionMove,
  judgeActorWithSession,
  loadBoundState,
  ownerIdOf,
  pingUserId,
} from "./plan-outbox-actions.ts";

type EscalationPlanMove = Extract<JudgePlanMove, { readonly kind: "decide_escalation" }>;
type JudgeSessionId = Extract<Actor, { readonly kind: "judge" }>["sessionId"];

function alreadyDecidedEscalation(state: PlanState, move: EscalationPlanMove, sessionId: JudgeSessionId): boolean {
  return state.decisions.some(
    (decision) =>
      decision.kind === "decide_escalation" &&
      decision.rev === state.plan.currentRev &&
      decision.by === sessionId &&
      decision.reason === move.reason,
  );
}

function applyDecideEscalationMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly move: EscalationPlanMove; readonly sessionId: JudgeSessionId },
): void {
  const state = loadBoundState(plans, input.cardKey, input.planId);
  if (state === null || alreadyDecidedEscalation(state, entry.move, entry.sessionId)) {
    return;
  }
  const authorId = pingUserId(input, entry.move.to);
  if (authorId === null) {
    return;
  }
  const by = judgeActorWithSession(entry.sessionId, {
    onBehalfOf: authorId,
    onBehalfOfOwner: ownerIdOf(input) === authorId,
  });
  plans.act({
    action: { decision: entry.move.reason, kind: "decide_escalation" },
    at: input.at,
    by,
    planId: state.plan.id,
  });
}

function unpauseLiftKey(sessionKey: string, index: number): string {
  return `judge-unpause:${sessionKey}:${String(index)}`;
}

function applyUnpauseMove(plans: JudgePlans, input: ReplayPlanMovesInput, index: number): void {
  if (typeof plans.liftPauses === "function") {
    plans.liftPauses(input.cardKey, input.at, unpauseLiftKey(input.sessionKey, index));
  }
}

function applyCardPlanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: IndexedPlanMove & { readonly sessionId: JudgeSessionId },
): "done" | "queued" | null {
  if (entry.move.kind === "decide_escalation") {
    applyDecideEscalationMove(plans, input, { move: entry.move, sessionId: entry.sessionId });
    return "done";
  }
  if (entry.move.kind === "unpause") {
    applyUnpauseMove(plans, input, entry.index);
    return "queued";
  }
  return null;
}

function applyDirectPlanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: IndexedPlanMove & { readonly sessionId: JudgeSessionId },
): "done" | "queued" | null {
  if (entry.move.kind === "question") {
    applyQuestionMove(plans, input, { move: entry.move, sessionId: entry.sessionId });
    return "done";
  }
  if (entry.move.kind === "answer") {
    applyAnswerMove(plans, input, { index: entry.index, move: entry.move, sessionId: entry.sessionId });
    return "done";
  }
  return applyCardPlanMove(plans, input, entry);
}

function isWorkPlanMove(
  move: JudgePlanMove,
): move is Extract<JudgePlanMove, { readonly kind: "plan" | "revise" | "replan" | "instruct" | "rework" }> {
  return (
    move.kind !== "question" && move.kind !== "answer" && move.kind !== "decide_escalation" && move.kind !== "unpause"
  );
}

export { applyDirectPlanMove, isWorkPlanMove };
