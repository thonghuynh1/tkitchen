import { checkPlanLegality, resolvePlanContext } from "./plan-move-legality.ts";
import type { JudgePlanMove } from "./contract.ts";
import type { PlanState } from "../../plans/index.ts";
import type { ResolvedValidationContext } from "./move-authors.ts";

const EMPTY_COUNT = 0;
const ONE_MOVE = 1;
const MIN_OPTIONS = 1;

type OptionalStringChoice =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "present"; readonly value: string };
type OptionalNumberChoice =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "present"; readonly value: number };
type OptionalNullableChoice = { readonly kind: "absent" } | { readonly kind: "present"; readonly value: string | null };
type PlanValidationOutcome = { readonly ok: true } | { readonly error: string; readonly ok: false };

function isAbsent(value: unknown): boolean {
  return value !== null && (value ?? null) === null;
}

function optionalString(record: Readonly<Record<string, unknown>>, key: string): OptionalStringChoice {
  const value = record[key];
  if (isAbsent(value)) {
    return { kind: "absent" };
  }
  if (typeof value === "string") {
    return { kind: "present", value };
  }
  return { kind: "invalid" };
}

function optionalNumber(record: Readonly<Record<string, unknown>>, key: string): OptionalNumberChoice {
  const value = record[key];
  if (isAbsent(value)) {
    return { kind: "absent" };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { kind: "present", value };
  }
  return { kind: "invalid" };
}

function optionalNullableString(record: Readonly<Record<string, unknown>>, key: string): OptionalNullableChoice {
  const value = record[key];
  if (value === null || typeof value === "string") {
    return { kind: "present", value };
  }
  return { kind: "absent" };
}

function buildPlanMove(
  brief: OptionalStringChoice,
  to: OptionalNumberChoice,
): { brief?: string; kind: "plan"; to?: number } {
  const move: { brief?: string; kind: "plan"; to?: number } = { kind: "plan" };
  if (brief.kind === "present") {
    move.brief = brief.value;
  }
  if (to.kind === "present") {
    move.to = to.value;
  }
  return move;
}

function planMoveFrom(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] !== "plan") {
    return null;
  }
  const brief = optionalString(record, "brief");
  const to = optionalNumber(record, "to");
  if (brief.kind === "invalid" || to.kind === "invalid") {
    return null;
  }
  return buildPlanMove(brief, to);
}

function reviseMoveFrom(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] !== "revise") {
    return null;
  }
  const brief = optionalString(record, "brief");
  if (brief.kind === "invalid") {
    return null;
  }
  if (brief.kind === "present") {
    return { brief: brief.value, kind: "revise" };
  }
  return { kind: "revise" };
}

function replanMoveFrom(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] !== "replan" || typeof record["to"] !== "number") {
    return null;
  }
  const brief = optionalString(record, "brief");
  if (brief.kind === "invalid") {
    return null;
  }
  if (brief.kind === "present") {
    return { brief: brief.value, kind: "replan", to: record["to"] };
  }
  return { kind: "replan", to: record["to"] };
}

function simplePlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  return planMoveFrom(record) ?? reviseMoveFrom(record) ?? replanMoveFrom(record);
}

function isStepPlanKind(kind: unknown): kind is "instruct" | "rework" {
  return kind === "instruct" || kind === "rework";
}

function stepPlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  const { kind, stepKey } = record;
  if (!isStepPlanKind(kind) || typeof stepKey !== "string") {
    return null;
  }
  const brief = optionalString(record, "brief");
  if (brief.kind === "invalid") {
    return null;
  }
  if (brief.kind === "present") {
    return { brief: brief.value, kind, stepKey };
  }
  return { kind, stepKey };
}

function parseStringArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const items = raw.filter((item): item is string => typeof item === "string");
  if (items.length !== raw.length) {
    return null;
  }
  return items;
}

function buildQuestionMove(
  text: string,
  options: readonly string[],
  record: Readonly<Record<string, unknown>>,
): JudgePlanMove {
  const assumption = optionalNullableString(record, "assumption");
  const recommended = optionalNullableString(record, "recommended");
  const move: {
    assumption?: string | null;
    kind: "question";
    options: readonly string[];
    recommended?: string | null;
    text: string;
  } = { kind: "question", options, text };
  if (assumption.kind === "present") {
    move.assumption = assumption.value;
  }
  if (recommended.kind === "present") {
    move.recommended = recommended.value;
  }
  return move;
}

function questionPlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] !== "question" || typeof record["text"] !== "string") {
    return null;
  }
  const options = parseStringArray(record["options"]);
  if (options === null) {
    return null;
  }
  return buildQuestionMove(record["text"], options, record);
}

function answerPlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (
    record["kind"] !== "answer" ||
    typeof record["to"] !== "number" ||
    typeof record["number"] !== "number" ||
    typeof record["answer"] !== "string"
  ) {
    return null;
  }
  return { answer: record["answer"], kind: "answer", number: record["number"], to: record["to"] };
}

function isEscalationReason(value: unknown): value is "revise" | "submit" {
  return value === "revise" || value === "submit";
}

function decideEscalationPlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  if (record["kind"] !== "decide_escalation" || typeof record["to"] !== "number") {
    return null;
  }
  if (!isEscalationReason(record["reason"])) {
    return null;
  }
  return { kind: "decide_escalation", reason: record["reason"], to: record["to"] };
}

function toPlanMove(record: Readonly<Record<string, unknown>>): JudgePlanMove | null {
  return (
    simplePlanMove(record) ??
    stepPlanMove(record) ??
    questionPlanMove(record) ??
    answerPlanMove(record) ??
    decideEscalationPlanMove(record)
  );
}

function validateQuestionShape(move: Extract<JudgePlanMove, { readonly kind: "question" }>): string | null {
  if (move.text.trim() === "") {
    return "question move requires non-empty text";
  }
  if (move.options.length < MIN_OPTIONS || move.options.some((opt) => opt.trim() === "")) {
    return "question move requires at least one non-empty option";
  }
  return null;
}

function validateStepShape(move: Extract<JudgePlanMove, { readonly kind: "instruct" | "rework" }>): string | null {
  if (move.stepKey.trim() === "") {
    return `${move.kind} requires a non-empty stepKey`;
  }
  return null;
}

function validateAnswerShape(move: Extract<JudgePlanMove, { readonly kind: "answer" }>): string | null {
  if (move.answer.trim() === "") {
    return "answer move requires a non-empty answer";
  }
  return null;
}

function validatePlanMoveShape(move: JudgePlanMove): string | null {
  if (move.kind === "instruct" || move.kind === "rework") {
    return validateStepShape(move);
  }
  if (move.kind === "question") {
    return validateQuestionShape(move);
  }
  if (move.kind === "answer") {
    return validateAnswerShape(move);
  }
  return null;
}

function validateAllPlanShapes(planMoves: readonly JudgePlanMove[]): string | null {
  for (const move of planMoves) {
    const shapeError = validatePlanMoveShape(move);
    if (shapeError !== null) {
      return shapeError;
    }
  }
  return null;
}

function isLoneOpeningPlan(planMoves: readonly JudgePlanMove[]): boolean {
  const [first] = planMoves;
  if (!first) {
    return false;
  }
  return planMoves.length === ONE_MOVE && first.kind === "plan";
}

function validateWithoutOpenPlan(planMoves: readonly JudgePlanMove[]): PlanValidationOutcome {
  if (isLoneOpeningPlan(planMoves)) {
    return { ok: true };
  }
  return { error: "plan moves require an open plan on the card", ok: false };
}

function validatePlanMoves(
  planMoves: readonly JudgePlanMove[],
  contextOrState: PlanState | ResolvedValidationContext | null = null,
): PlanValidationOutcome {
  if (planMoves.length === EMPTY_COUNT) {
    return { ok: true };
  }
  const shapeError = validateAllPlanShapes(planMoves);
  if (shapeError !== null) {
    return { error: shapeError, ok: false };
  }
  const context = resolvePlanContext(contextOrState);
  if (context.planState === null) {
    return validateWithoutOpenPlan(planMoves);
  }
  return checkPlanLegality(context.planState, planMoves, context);
}

export { toPlanMove, validatePlanMoves };
