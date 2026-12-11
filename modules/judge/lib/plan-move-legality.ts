import type { Actor, PlanMove, PlanState } from "../../plans/index.ts";
import { actorFor, checkMoves } from "../../plans/index.ts";
import { isSessionId, isUserId } from "../../identities/index.ts";
import type { JudgePlanMove } from "./contract.ts";
import type { ResolvedValidationContext } from "./move-authors.ts";

const JUDGE_CHECK_SESSION = "judgemovevalidator";

type PlanLegalityOutcome = { readonly ok: true } | { readonly error: string; readonly ok: false };

function toCheckPlanMove(move: JudgePlanMove): PlanMove {
  if (move.kind === "instruct" || move.kind === "rework") {
    return { kind: move.kind, stepKey: move.stepKey };
  }
  if (move.kind === "answer") {
    return { kind: "answer", question: move.number };
  }
  if (move.kind === "decide_escalation") {
    return { decision: move.reason, kind: "decide_escalation" };
  }
  return { kind: move.kind };
}

function judgeCheckSession(): Extract<Actor, { readonly kind: "judge" }>["sessionId"] {
  if (!isSessionId(JUDGE_CHECK_SESSION)) {
    throw new Error("invalid judge check session id");
  }
  return JUDGE_CHECK_SESSION;
}

function movePingSeq(move: JudgePlanMove): number | null {
  if ("to" in move && typeof move.to === "number") {
    return move.to;
  }
  return null;
}

function judgeForAuthor(author: string | undefined, ownerId: ResolvedValidationContext["ownerId"]): Actor {
  const sessionId = judgeCheckSession();
  if (typeof author !== "string" || !isUserId(author)) {
    return { kind: "judge", sessionId };
  }
  if (ownerId !== null && author === ownerId) {
    return { kind: "judge", onBehalfOf: author, onBehalfOfOwner: true, sessionId };
  }
  return { kind: "judge", onBehalfOf: author, sessionId };
}

function actorForJudgeMove(move: JudgePlanMove, context: ResolvedValidationContext): Actor {
  const to = movePingSeq(move);
  if (to === null || context.pingAuthors === null) {
    return actorFor("judge");
  }
  return judgeForAuthor(context.pingAuthors.get(to), context.ownerId);
}

function resolvePlanContext(
  contextOrState: Readonly<PlanState> | ResolvedValidationContext | null,
): ResolvedValidationContext {
  if (contextOrState === null) {
    return { hasActivePause: false, ownerId: null, pingAuthors: null, planState: null };
  }
  if ("plan" in contextOrState) {
    return { hasActivePause: false, ownerId: null, pingAuthors: null, planState: contextOrState };
  }
  return contextOrState;
}

type CheckedJudgeMove = PlanMove & { readonly source: JudgePlanMove };

function isEscalationReason(value: unknown): value is "revise" | "submit" {
  return value === "revise" || value === "submit";
}

function parseUnpauseMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] === "unpause" && typeof record["to"] === "number") {
    return { kind: "unpause", to: record["to"] };
  }
  return null;
}

function parseEscalationMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (
    record["kind"] === "decide_escalation" &&
    typeof record["to"] === "number" &&
    isEscalationReason(record["reason"])
  ) {
    return { kind: "decide_escalation", reason: record["reason"], to: record["to"] };
  }
  return null;
}

function parseControlMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  return parseUnpauseMove(record) ?? parseEscalationMove(record);
}

function checkPauseRequirement(
  planMoves: readonly JudgePlanMove[],
  context: ResolvedValidationContext,
): PlanLegalityOutcome {
  if (planMoves.some((move) => move.kind === "unpause") && !context.hasActivePause) {
    return { error: "unpause requires an active work pause", ok: false };
  }
  return { ok: true };
}

function checkPlanLegality(
  planState: PlanState,
  planMoves: readonly JudgePlanMove[],
  context: ResolvedValidationContext,
): PlanLegalityOutcome {
  const checked: readonly CheckedJudgeMove[] = planMoves.map((move) => ({ ...toCheckPlanMove(move), source: move }));
  const legal = checkMoves(planState, checked, (entry: CheckedJudgeMove) => actorForJudgeMove(entry.source, context));
  if (!legal.ok) {
    return { error: legal.reason, ok: false };
  }
  return { ok: true };
}

export { checkPauseRequirement, checkPlanLegality, parseControlMove, resolvePlanContext };
