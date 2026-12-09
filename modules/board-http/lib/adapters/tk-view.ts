import type { PlanView, StepRun } from "../../../plans/index.ts";
import type { TkContext } from "./tk-context.ts";

type StepEntry = PlanView["steps"][number];

function viewOf(ctx: TkContext): PlanView | null {
  const plan = ctx.store.load(ctx.planId);
  if (plan === null) {
    return null;
  }
  const view = ctx.store.view(plan.cardId);
  if (view === null || view.plan.id !== ctx.planId) {
    return null;
  }
  return view;
}

function stepOf(view: PlanView, key: string | null): StepEntry | null {
  return view.steps.find((item) => item.def.key === key) ?? null;
}

function stepRunOf(view: PlanView, key: string | null): StepRun | null {
  const step = stepOf(view, key);
  if (step === null) {
    return null;
  }
  return step.run;
}

function currentStepRun(ctx: TkContext, key: string | null): StepRun | null {
  const view = viewOf(ctx);
  if (view === null) {
    return null;
  }
  return stepRunOf(view, key);
}

export { currentStepRun, stepOf, stepRunOf, viewOf };
