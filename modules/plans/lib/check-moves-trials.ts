import type { Actor, PlanAction, PlanState, StepAction } from "./contract.ts";
import { applyPlanAction } from "./plan-moves.ts";
import { applyStepAction } from "./step-moves.ts";

const AT = "";

type LegalOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

function ok(): LegalOutcome {
  return { ok: true };
}

function no(reason: string): LegalOutcome {
  return { ok: false, reason };
}

function trialPlan(state: PlanState, action: PlanAction, actor: Actor): LegalOutcome {
  const outcome = applyPlanAction(state, { action, at: AT, by: actor });
  if (outcome.kind === "done") {
    return ok();
  }
  if (outcome.kind === "stale") {
    return no(`stale revision, current is ${String(outcome.version)}`);
  }
  return no(outcome.reason);
}

function trialStep(
  state: PlanState,
  step: { readonly action: StepAction; readonly expectedVersion: number | undefined; readonly stepKey: string },
  actor: Actor,
): LegalOutcome {
  const run = state.stepRuns.find((item) => item.key === step.stepKey);
  if (!run) {
    return no("step has no run");
  }
  const expectedVersion = step.expectedVersion ?? run.version;
  const outcome = applyStepAction(state, { action: step.action, by: actor, expectedVersion, key: step.stepKey });
  if (outcome.kind === "done") {
    return ok();
  }
  if (outcome.kind === "stale") {
    return no(`stale step version ${String(expectedVersion)}, current is ${String(outcome.version)}`);
  }
  return no(outcome.reason);
}

export type { LegalOutcome };
export { no, ok, trialPlan, trialStep };
