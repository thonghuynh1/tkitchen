import type {
  Actor,
  Plan,
  PlanActInput,
  PlanDraft,
  PlanId,
  PlanStore,
  PlanView,
  StepAction,
} from "../../modules/plans/index.ts";
import { OWNER, cardId, planId } from "./plans-oracle.ts";

const AT = "2026-12-05T00:00:00.000Z";
const CARD = cardId("card-plans-sim-01");
const PLAN = planId("plan-sim-0001");
const ZERO = 0;
const ONE = 1;
const HALF = 0.5;
const PR_URL = "https://example.invalid/pr";
const SUBMIT_STEP: StepAction = { kind: "submit_for_review", prUrl: PR_URL };

const DRAFT_A: PlanDraft = {
  body: "Alpha body",
  steps: [
    { dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" },
    { dependsOn: ["alpha"], key: "beta", repo: null, substeps: [], title: "Beta" },
  ],
};
const DRAFT_B: PlanDraft = {
  body: "Beta body",
  steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }],
};

type StepEntry = PlanView["steps"][number];
type Note = (invariant: string, detail: string) => void;

interface StepMove {
  readonly action: StepAction;
  readonly by: Actor;
}

function openPlan(store: Pick<PlanStore, "open">, id: PlanId): void {
  store.open({ at: AT, by: OWNER, cardId: CARD, id, repo: null });
}

function act(
  store: Pick<PlanStore, "act">,
  { action, by }: Pick<PlanActInput, "action" | "by">,
  id = PLAN,
): ReturnType<PlanStore["act"]> {
  return store.act({ action, at: AT, by, planId: id });
}

function isOpen(plan: Plan | null): plan is Plan {
  return plan !== null && plan.status !== "closed" && plan.status !== "skipped";
}

function answeredQuestions(view: PlanView | null): number[] {
  if (view === null) {
    return [];
  }
  return view.questions.filter((question) => question.answer !== null).map((question) => question.number);
}

function stepByKey(view: PlanView | null, key: string | null): StepEntry | null {
  if (view === null) {
    return null;
  }
  return view.steps.find((entry) => entry.def.key === key) ?? null;
}

export {
  AT,
  CARD,
  DRAFT_A,
  DRAFT_B,
  HALF,
  ONE,
  PLAN,
  SUBMIT_STEP,
  ZERO,
  act,
  answeredQuestions,
  isOpen,
  openPlan,
  stepByKey,
};
export type { Note, StepEntry, StepMove };
