import type { Actor, PlanId, PlanState, WorkId } from "../../plans/index.ts";
import type { IndexedPlanMove, ReplayPlanMovesInput, WorkPlanMove } from "./plan-outbox-actions.ts";
import type { JudgePlanMove, JudgePlans } from "./contract.ts";
import {
  indexedPlanMoves,
  isSessionPlan,
  judgeActorWithSession,
  loadBoundPlan,
  loadBoundState,
  notifyWorkQueued,
  ownerIdOf,
  pingUserId,
  workRevFor,
  workRoleFor,
  workStepKeyFor,
} from "./plan-outbox-actions.ts";
import { isPlanId, isWorkId } from "../../plans/index.ts";
import { latestPlanState, resumeFromFor, reviseBrief } from "./plan-outbox-revise.ts";
import { applyDirectPlanMove } from "./plan-outbox-escalation.ts";
import { createHash } from "node:crypto";
import { isCardId } from "../../cards/index.ts";
import { isSessionId } from "../../identities/index.ts";

const HASH_START = 0;
const EMPTY_COUNT = 0;
const WORK_ID_LENGTH = 32;
const PLAN_ID_HASH_LENGTH = 24;
const SESSION_PAD_LENGTH = 16;

type ReplanMove = Extract<JudgePlanMove, { readonly kind: "replan" }>;

interface ApplyWorkInput {
  readonly at: string;
  readonly index: number;
  readonly move: WorkPlanMove;
  readonly planId: PlanId;
  readonly rev: number;
  readonly sessionKey: string;
  readonly state: PlanState;
}

function sha256Hex(seed: string, length: number): string {
  return createHash("sha256").update(seed, "utf8").digest("hex").slice(HASH_START, length);
}
function judgeWorkId(sessionKey: string, moveIndex: number): WorkId {
  const workId = `work-${sha256Hex(`judge-work\0${sessionKey}\0${String(moveIndex)}`, WORK_ID_LENGTH)}`;
  if (!isWorkId(workId)) {
    throw new Error("generated judge work id is invalid");
  }
  return workId;
}
function judgePlanId(sessionKey: string): PlanId {
  const planId = `plan-${sha256Hex(`judge-plan\0${sessionKey}`, PLAN_ID_HASH_LENGTH)}`;
  if (!isPlanId(planId)) {
    throw new Error("generated judge plan id is invalid");
  }
  return planId;
}

function normalizedSessionId(sessionKey: string): Extract<Actor, { readonly kind: "judge" }>["sessionId"] {
  let normalized = sessionKey;
  if (!isSessionId(normalized)) {
    normalized = sha256Hex(`judge-session\0${sessionKey}`, SESSION_PAD_LENGTH);
  }
  if (!isSessionId(normalized)) {
    throw new Error("generated judge session id is invalid");
  }
  return normalized;
}

function ownerBehalfActor(
  input: ReplayPlanMovesInput,
  seq: number | undefined,
): Extract<Actor, { readonly kind: "judge" }> {
  const sessionId = normalizedSessionId(input.sessionKey);
  const author = pingUserId(input, seq) ?? ownerIdOf(input);
  if (author !== null) {
    return judgeActorWithSession(sessionId, { onBehalfOf: author, onBehalfOfOwner: true });
  }
  return judgeActorWithSession(sessionId);
}

function applyWorkMove(plans: JudgePlans, input: ApplyWorkInput): boolean {
  const freshState = latestPlanState(plans, input.planId, input.state);
  const outcome = plans.enqueueWork({
    at: input.at,
    brief: reviseBrief(input.move, freshState),
    executor: null,
    id: judgeWorkId(input.sessionKey, input.index),
    planId: input.planId,
    requestedBy: input.sessionKey,
    resumeFrom: resumeFromFor(plans, input.move, input.planId),
    rev: input.rev,
    role: workRoleFor(input.move),
    stepKey: workStepKeyFor(input.move),
  });
  return outcome.kind === "queued" || outcome.kind === "existing";
}

function openSessionPlan(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  options: { readonly pingSeq: number | undefined; readonly repo: string | null },
): PlanState | null {
  if (!isCardId(input.cardKey)) {
    return null;
  }
  const newPlanId = judgePlanId(input.sessionKey);
  plans.open({
    at: input.at,
    by: ownerBehalfActor(input, options.pingSeq),
    cardId: input.cardKey,
    id: newPlanId,
    repo: options.repo,
  });
  const state = plans.loadStateForCard(input.cardKey);
  if (state === null || state.plan.id !== newPlanId) {
    return null;
  }
  return state;
}

function enqueueWorkOnState(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  spec: { readonly index: number; readonly move: WorkPlanMove; readonly state: PlanState },
): "queued" | "done" {
  const queued = applyWorkMove(plans, {
    at: input.at,
    index: spec.index,
    move: spec.move,
    planId: spec.state.plan.id,
    rev: workRevFor(spec.move, spec.state.plan),
    sessionKey: input.sessionKey,
    state: spec.state,
  });
  if (queued) {
    return "queued";
  }
  return "done";
}

function closeCurrentForReplan(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  spec: { readonly current: PlanState; readonly pingSeq: number },
): { readonly ok: true; readonly repo: string | null } | { readonly ok: false } {
  if (typeof input.planId === "string" && spec.current.plan.id !== input.planId) {
    return { ok: false };
  }
  const closed = plans.act({
    action: { kind: "close" },
    at: input.at,
    by: ownerBehalfActor(input, spec.pingSeq),
    planId: spec.current.plan.id,
  });
  if (closed.kind !== "done") {
    return { ok: false };
  }
  return { ok: true, repo: spec.current.plan.repo };
}

function closedByThisSession(plans: JudgePlans, input: ReplayPlanMovesInput): PlanState | null {
  const bound = loadBoundPlan(plans, input);
  if (bound === null) {
    return null;
  }
  const sessionId = normalizedSessionId(input.sessionKey);
  if (
    bound.plan.status === "closed" &&
    bound.decisions.some((decision) => decision.kind === "close" && decision.by === sessionId)
  ) {
    return bound;
  }
  return null;
}

function prepareReplanRepo(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  spec: { readonly current: PlanState | null; readonly pingSeq: number },
): { readonly ok: true; readonly repo: string | null } | { readonly ok: false } {
  if (spec.current === null) {
    const bound = closedByThisSession(plans, input);
    if (bound === null) {
      return { ok: false };
    }
    return { ok: true, repo: bound.plan.repo };
  }
  return closeCurrentForReplan(plans, input, { current: spec.current, pingSeq: spec.pingSeq });
}

function reopenAndQueue(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  spec: { readonly current: PlanState | null; readonly index: number; readonly move: ReplanMove },
): "missing" | "queued" | "done" {
  const closed = prepareReplanRepo(plans, input, { current: spec.current, pingSeq: spec.move.to });
  if (!closed.ok) {
    return "missing";
  }
  const opened = openSessionPlan(plans, input, { pingSeq: spec.move.to, repo: closed.repo });
  if (opened === null) {
    return "missing";
  }
  return enqueueWorkOnState(plans, input, { index: spec.index, move: spec.move, state: opened });
}

function applyReplanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: ReplanMove },
): "missing" | "queued" | "done" {
  const newPlanId = judgePlanId(input.sessionKey);
  const current = plans.loadStateForCard(input.cardKey);
  if (isSessionPlan(current, newPlanId)) {
    return enqueueWorkOnState(plans, input, { index: entry.index, move: entry.move, state: current });
  }
  return reopenAndQueue(plans, input, { current, index: entry.index, move: entry.move });
}

function applyOpeningPlanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: Extract<WorkPlanMove, { readonly kind: "plan" }> },
): "missing" | "queued" | "done" {
  const newPlanId = judgePlanId(input.sessionKey);
  let state = plans.loadStateForCard(input.cardKey);
  state ??= openSessionPlan(plans, input, { pingSeq: entry.move.to, repo: null });
  if (state === null || state.plan.id !== newPlanId) {
    return "missing";
  }
  return enqueueWorkOnState(plans, input, { index: entry.index, move: entry.move, state });
}

function applyWorkFromPlan(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: { readonly index: number; readonly move: WorkPlanMove },
): "missing" | "queued" | "done" {
  if (entry.move.kind === "replan") {
    return applyReplanMove(plans, input, { index: entry.index, move: entry.move });
  }
  if (entry.move.kind === "plan" && input.planId === null) {
    return applyOpeningPlanMove(plans, input, { index: entry.index, move: entry.move });
  }
  const state = loadBoundState(plans, input.cardKey, input.planId);
  if (state === null) {
    return "missing";
  }
  return enqueueWorkOnState(plans, input, { index: entry.index, move: entry.move, state });
}

function applySinglePlanMove(
  plans: JudgePlans,
  input: ReplayPlanMovesInput,
  entry: IndexedPlanMove,
): "missing" | "queued" | "done" {
  const sessionId = normalizedSessionId(input.sessionKey);
  if (applyDirectPlanMove(plans, input, { ...entry, sessionId })) {
    return "done";
  }
  if (entry.move.kind === "question" || entry.move.kind === "answer" || entry.move.kind === "decide_escalation") {
    return "done";
  }
  return applyWorkFromPlan(plans, input, { index: entry.index, move: entry.move });
}

function runPlanMovesLoop(plans: JudgePlans, input: ReplayPlanMovesInput, indexed: readonly IndexedPlanMove[]): void {
  let queuedAny = false;
  try {
    for (const entry of indexed) {
      const outcome = applySinglePlanMove(plans, input, entry);
      if (outcome === "missing") {
        break;
      }
      if (outcome === "queued") {
        queuedAny = true;
      }
    }
  } finally {
    if (queuedAny) {
      notifyWorkQueued(plans);
    }
  }
}

function replayPlanMoves(input: ReplayPlanMovesInput): void {
  const { moves, plans } = input;
  if (!plans) {
    return;
  }
  const indexed = indexedPlanMoves(moves);
  if (indexed.length === EMPTY_COUNT) {
    return;
  }
  runPlanMovesLoop(plans, input, indexed);
}

export { judgePlanId, judgeWorkId, replayPlanMoves };
