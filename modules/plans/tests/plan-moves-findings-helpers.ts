import { AT, ONE, OTHER_SESSION, OWNER, ROUTER, THREE, TWO, planState } from "./move-fixtures.ts";
import type { Actor, PlanAction, PlanLifecycle, PlanValidation } from "../index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import { SeededStore } from "./seeded-store.ts";

function judgeSession(raw: string): Extract<Actor, { readonly kind: "judge" }>["sessionId"] {
  if (!isSessionId(raw)) {
    throw new Error(`bad session: ${raw}`);
  }
  return raw;
}

function ownerJudgeActor(): Actor {
  return {
    kind: "judge",
    onBehalfOf: userIdFromGithub(ONE),
    onBehalfOfOwner: true,
    sessionId: judgeSession("judgesession0001"),
  };
}

function memberJudgeActor(): Actor {
  return {
    kind: "judge",
    onBehalfOf: userIdFromGithub(TWO),
    sessionId: judgeSession("judgesession0001"),
  };
}

function blockerOn(rev: number): readonly PlanValidation[] {
  return [
    {
      at: AT,
      findings: [{ addressedRev: null, ignoredReason: null, level: "blocker", number: ONE, rev, text: "open" }],
      rev,
      session: OTHER_SESSION,
      verdict: "not_ready",
    },
  ];
}

function blockedValidations(): readonly PlanValidation[] {
  return [ONE, TWO, THREE].map((rev) => ({
    at: AT,
    findings: [{ addressedRev: null, ignoredReason: null, level: "blocker", number: ONE, rev, text: "blocked" }],
    rev,
    session: OTHER_SESSION,
    verdict: "not_ready",
  }));
}

function cautionValidations(): readonly PlanValidation[] {
  return [ONE, TWO, THREE].map((rev) => ({
    at: AT,
    findings: [{ addressedRev: null, ignoredReason: null, level: "warning", number: ONE, rev, text: "nit" }],
    rev,
    session: OTHER_SESSION,
    verdict: "ready",
  }));
}

interface HardBlockCase {
  readonly action: PlanAction;
  readonly by: Actor;
  readonly state: PlanLifecycle;
}

function hardBlockCases(): readonly HardBlockCase[] {
  return [
    { action: { kind: "submit" }, by: ROUTER, state: planState({}, { validations: blockerOn(ONE) }) },
    { action: { kind: "force_submit" }, by: OWNER, state: planState({}, { validations: blockerOn(ONE) }) },
    {
      action: { kind: "approve", rev: ONE },
      by: OWNER,
      state: planState({ status: "pending_approval" }, { validations: blockerOn(ONE) }),
    },
    {
      action: { kind: "hand_over", rev: ONE },
      by: OWNER,
      state: planState({ approvedRev: ONE, status: "approved" }, { validations: blockerOn(ONE) }),
    },
  ];
}

function loadSeeded(state: PlanLifecycle): PlanLifecycle {
  const store = new SeededStore();
  try {
    store.seed(state);
    const loaded = store.loadState(state.plan.id);
    if (loaded === null) {
      throw new Error("expected loaded state");
    }
    return loaded;
  } finally {
    store.close();
  }
}

export { blockedValidations, cautionValidations, hardBlockCases, loadSeeded, memberJudgeActor, ownerJudgeActor };
