import type { Actor, PlanDraft, PlanId } from "../index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const FIRST_NUMBER = 1;
const NONE = 0;
const SECOND_NUMBER = 2;
const THIRD_NUMBER = 3;
const STALE_VERSION = 9;
const OWNER: Actor = { id: userIdFromGithub(FIRST_NUMBER), kind: "owner" };
function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const JUDGE: Actor = { kind: "judge", sessionId: sessionId("judgesession0001") };
const ROUTER: Actor = { kind: "router" };
const AGENT: Actor = { kind: "agent", sessionId: sessionId("agentsession00001") };
const REVIEWER: Actor = { kind: "agent", sessionId: sessionId("reviewersession01") };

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

const FIRST: PlanDraft = {
  body: "First body",
  steps: [
    { dependsOn: [], key: "alpha", repo: "repo-a", substeps: ["one"], title: "Alpha" },
    { dependsOn: ["alpha"], key: "beta", repo: null, substeps: [], title: "Beta" },
  ],
};

const SECOND: PlanDraft = { body: "Second body", steps: FIRST.steps };

const CARD = cardId("card-0001");
const PLAN = planId("plan-0001");
const EMPTY = { body: "Empty", steps: [] };

function present<Value>(value: Value | null): Value {
  if (value === null) {
    throw new Error("Expected a stored plan or view");
  }
  return value;
}

export {
  AGENT,
  AT,
  CARD,
  EMPTY,
  FIRST,
  FIRST_NUMBER,
  JUDGE,
  NONE,
  OWNER,
  PLAN,
  REVIEWER,
  ROUTER,
  SECOND,
  SECOND_NUMBER,
  STALE_VERSION,
  THIRD_NUMBER,
  cardId,
  planId,
  present,
  sessionId,
};
