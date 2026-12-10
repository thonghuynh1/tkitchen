import { AT, CARD, ONE, OWNER, PLAN, makePlansPort, ownerLinesMap, parseId } from "./plan-moves-outbox-helpers.ts";
import type { PlanDecision } from "../../plans/index.ts";
import type { SqlitePlanStore } from "../../plans/adapters.ts";
import { isSessionId } from "../../identities/index.ts";
import type { replayPlanMoves } from "../index.ts";

type ReadonlyPlans = Readonly<SqlitePlanStore>;

const FIRST_PARAM = 0;
const TWO = 2;
const THREE = 3;

function seedThreeBlockedRevisions(plans: ReadonlyPlans): void {
  const verifier = { kind: "agent" as const, sessionId: parseId("verifiersess00001", isSessionId) };
  for (const [index, rev] of [ONE, TWO, THREE].entries()) {
    plans.save({
      at: AT,
      baseRev: index,
      by: { id: OWNER, kind: "owner" },
      draft: {
        body: `Rev ${String(rev)}`,
        steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }],
      },
      incorporates: [],
      planId: PLAN,
    });
    plans.act({
      action: { findings: [{ level: "blocker", text: `blocker ${String(rev)}` }], kind: "validate", rev },
      at: AT,
      by: verifier,
      planId: PLAN,
    });
  }
}

function escalationReplayInput(plans: ReadonlyPlans): Parameters<typeof replayPlanMoves>[typeof FIRST_PARAM] {
  const wakes: number[] = [];
  return {
    at: AT,
    cardKey: CARD,
    linesBySeq: ownerLinesMap("@waiter please revise it"),
    moves: [{ kind: "decide_escalation", reason: "revise", to: ONE }, { kind: "revise" }],
    owner: { id: OWNER, login: (): string => "owner" },
    planId: PLAN,
    plans: makePlansPort(plans, () => {
      wakes.push(ONE);
    }),
    sessionKey: "judgesession-esc-replay",
  };
}

function planDecisionsOf(plans: ReadonlyPlans): readonly PlanDecision[] {
  const state = plans.loadState(PLAN);
  if (state === null) {
    throw new Error("expected plan state");
  }
  return state.decisions;
}

function mustOpenPlan(
  plans: Readonly<{ openPlanFor: (card: typeof CARD) => { id: typeof PLAN } | null }>,
): typeof PLAN {
  const open = plans.openPlanFor(CARD);
  if (open === null) {
    throw new Error("expected an open plan");
  }
  return open.id;
}

export { THREE, escalationReplayInput, mustOpenPlan, planDecisionsOf, seedThreeBlockedRevisions };
