import type { JudgePlanMove } from "./contract.ts";
import type { PlanState } from "../../plans/index.ts";
import type { UserId } from "../../identities/index.ts";
import { isUserId } from "../../identities/index.ts";

type AuthorOutcome = { readonly ok: true } | { readonly error: string; readonly ok: false };

interface ValidateMovesOptions {
  readonly hasActivePause?: boolean | undefined;
  readonly ownerId?: UserId | null | undefined;
  readonly pingAuthors?: ReadonlyMap<number, string> | undefined;
  readonly planState?: PlanState | null | undefined;
}

interface ResolvedValidationContext {
  readonly hasActivePause: boolean;
  readonly ownerId: UserId | null;
  readonly pingAuthors: ReadonlyMap<number, string> | null;
  readonly planState: PlanState | null;
}

interface AuthorCheck {
  readonly context: ResolvedValidationContext;
  readonly wanted: ReadonlySet<number>;
}

function authorOf(pingAuthors: ReadonlyMap<number, string> | null, to: number): string | null {
  if (pingAuthors === null) {
    return null;
  }
  return pingAuthors.get(to) ?? null;
}

function ownerActionLabel(kind: "decide_escalation" | "plan" | "replan" | "unpause"): string {
  if (kind === "plan") {
    return "open a plan";
  }
  if (kind === "decide_escalation") {
    return "decide an escalation";
  }
  if (kind === "unpause") {
    return "unpause";
  }
  return "replan";
}

function checkOwnerPingBinding(
  kind: "decide_escalation" | "plan" | "replan" | "unpause",
  to: number,
  check: AuthorCheck,
): AuthorOutcome {
  if (!check.wanted.has(to)) {
    return { error: `${kind} move references a ping outside the session: ${String(to)}`, ok: false };
  }
  const { ownerId, pingAuthors } = check.context;
  if (ownerId === null || authorOf(pingAuthors, to) !== ownerId) {
    return {
      error: `only the host owner can ${ownerActionLabel(kind)} (ping ${String(to)} is not by the owner)`,
      ok: false,
    };
  }
  return { ok: true };
}

function checkPlanMoveAuthor(
  move: Extract<JudgePlanMove, { readonly kind: "plan" }>,
  check: AuthorCheck,
): AuthorOutcome {
  if (typeof move.to === "number") {
    return checkOwnerPingBinding("plan", move.to, check);
  }
  if (check.context.planState === null) {
    return { error: "opening a plan requires naming the owner's ping (to)", ok: false };
  }
  return { ok: true };
}

function checkAnswerAuthor(to: number, check: AuthorCheck): AuthorOutcome {
  if (!check.wanted.has(to)) {
    return { error: `answer move references a ping outside the session: ${String(to)}`, ok: false };
  }
  const { pingAuthors } = check.context;
  if (pingAuthors === null) {
    return { ok: true };
  }
  const author = authorOf(pingAuthors, to);
  if (author === null || !isUserId(author)) {
    return { error: `answer move ping ${String(to)} has no board user author`, ok: false };
  }
  return { ok: true };
}

function isOwnerOnlyMove(
  move: JudgePlanMove,
): move is Extract<JudgePlanMove, { readonly kind: "decide_escalation" | "replan" | "unpause" }> {
  return move.kind === "replan" || move.kind === "decide_escalation" || move.kind === "unpause";
}

function checkSinglePlanAuthor(move: JudgePlanMove, check: AuthorCheck): AuthorOutcome {
  if (move.kind === "plan") {
    return checkPlanMoveAuthor(move, check);
  }
  if (isOwnerOnlyMove(move)) {
    return checkOwnerPingBinding(move.kind, move.to, check);
  }
  if (move.kind === "answer") {
    return checkAnswerAuthor(move.to, check);
  }
  return { ok: true };
}

function validatePlanAuthors(
  planMoves: readonly JudgePlanMove[],
  pingSeqs: readonly number[],
  context: ResolvedValidationContext,
): AuthorOutcome {
  const check = { context, wanted: new Set(pingSeqs) };
  for (const move of planMoves) {
    const outcome = checkSinglePlanAuthor(move, check);
    if (!outcome.ok) {
      return outcome;
    }
  }
  return { ok: true };
}

function fromOptions(options: ValidateMovesOptions): ResolvedValidationContext {
  return {
    hasActivePause: options.hasActivePause ?? false,
    ownerId: options.ownerId ?? null,
    pingAuthors: options.pingAuthors ?? null,
    planState: options.planState ?? null,
  };
}

function resolveContext(input: PlanState | ValidateMovesOptions | null | undefined): ResolvedValidationContext {
  if (input === null || typeof input !== "object") {
    return { hasActivePause: false, ownerId: null, pingAuthors: null, planState: null };
  }
  if ("plan" in input) {
    return { hasActivePause: false, ownerId: null, pingAuthors: null, planState: input };
  }
  return fromOptions(input);
}

export { resolveContext, validatePlanAuthors };
export type { ResolvedValidationContext, ValidateMovesOptions };
