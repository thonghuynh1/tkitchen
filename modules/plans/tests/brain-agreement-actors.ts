import type { Actor, PlanId } from "../index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const ZERO = 0;
const ONE = 1;
const SESSION_A = "modelsessionaaaa01";
const SESSION_B = "modelsessionbbbb01";

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const OWNER: Actor = { id: userIdFromGithub(ONE), kind: "owner" };
const ROUTER: Actor = { kind: "router" };
const JUDGE: Actor = { kind: "judge", onBehalfOf: userIdFromGithub(ONE), sessionId: sessionId(SESSION_A) };
type AgentActor = Extract<Actor, { kind: "agent" }>;

const AGENT_A: AgentActor = { kind: "agent", sessionId: sessionId(SESSION_A) };
const AGENT_B: AgentActor = { kind: "agent", sessionId: sessionId(SESSION_B) };

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

function agentForSession(session: string | null): AgentActor {
  if (session === SESSION_B) {
    return AGENT_B;
  }
  return AGENT_A;
}

function otherAgent(session: string | null): AgentActor {
  if (session === SESSION_B) {
    return AGENT_A;
  }
  return AGENT_B;
}

export {
  AGENT_A,
  AGENT_B,
  AT,
  JUDGE,
  ONE,
  OWNER,
  ROUTER,
  SESSION_A,
  SESSION_B,
  ZERO,
  agentForSession,
  cardId,
  otherAgent,
  planId,
};
