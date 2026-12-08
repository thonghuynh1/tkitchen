import type { ActOutcome, Actor, PlanId, PlanStore, WorkRun } from "../../../plans/index.ts";
import type { TkAnswerClaim } from "../contract.ts";
import type { UserId } from "../../../identities/index.ts";
import { isSessionId } from "../../../identities/index.ts";

const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_FORBIDDEN = 403;
const STATUS_CONFLICT = 409;
const STATUS_UNPROCESSABLE = 422;
const STATUS_INTERNAL = 500;

type Body = Readonly<Record<string, unknown>>;

interface TkReply {
  readonly body: unknown;
  readonly status: number;
  readonly wrote: boolean;
}

interface TkContext {
  readonly at: string;
  readonly body: Body;
  readonly hasMemberAnswer: (claim: TkAnswerClaim) => boolean;
  readonly planId: PlanId;
  readonly run: WorkRun;
  readonly store: PlanStore;
}

type TkOperation = (ctx: TkContext) => TkReply;

function failure(status: number, error: string, extra: Body = {}): TkReply {
  return { body: { error, ok: false, ...extra }, status, wrote: false };
}

function readReply(body: Body): TkReply {
  return { body: { ok: true, ...body }, status: STATUS_OK, wrote: false };
}

function writeReply(body: Body): TkReply {
  return { body: { ok: true, ...body }, status: STATUS_OK, wrote: true };
}

function badRequest(error: string): TkReply {
  return failure(STATUS_BAD_REQUEST, error);
}

function forbidden(error: string): TkReply {
  return failure(STATUS_FORBIDDEN, error);
}

function conflict(error: string, extra: Body = {}): TkReply {
  return failure(STATUS_CONFLICT, error, extra);
}

function unprocessable(errors: readonly string[]): TkReply {
  return failure(STATUS_UNPROCESSABLE, "invalid plan", { errors });
}

function internal(error: string): TkReply {
  return failure(STATUS_INTERNAL, error);
}

function actReply(outcome: ActOutcome): TkReply {
  if (outcome.kind === "done") {
    return writeReply({ plan: outcome.plan });
  }
  if (outcome.kind === "refused") {
    return conflict(outcome.reason);
  }
  return conflict("stale", { version: outcome.version });
}

function agentOf(run: WorkRun): Actor | null {
  if (!isSessionId(run.id)) {
    return null;
  }
  return { kind: "agent", sessionId: run.id };
}

function asAgent(ctx: TkContext, act: (by: Actor) => TkReply): TkReply {
  const by = agentOf(ctx.run);
  if (by === null) {
    return internal("run id cannot hold a plan session");
  }
  return act(by);
}

function asJudgeFor(ctx: TkContext, member: UserId, act: (by: Actor) => TkReply): TkReply {
  if (!isSessionId(ctx.run.id)) {
    return internal("run id cannot hold a plan session");
  }
  return act({ kind: "judge", onBehalfOf: member, sessionId: ctx.run.id });
}

export {
  actReply,
  asAgent,
  asJudgeFor,
  badRequest,
  conflict,
  failure,
  forbidden,
  readReply,
  unprocessable,
  writeReply,
};
export type { Body, TkContext, TkOperation, TkReply };
