import { addQuestion, answerQuestion, loadPlan, savePlan } from "./tk-plan-ops.ts";
import { finishWork, readGuide, startWork } from "./tk-work-ops.ts";
import { updateStep, validateStep } from "./tk-step-ops.ts";
import type { TkOperation } from "./tk-context.ts";
import type { WorkRole } from "../../../plans/index.ts";

interface TkRoute {
  readonly method: "GET" | "POST";
  readonly operate: TkOperation;
  readonly roles: readonly WorkRole[];
}

const EVERY_ROLE: readonly WorkRole[] = ["planner", "verifier", "implementer", "reviewer"];

const TK_ROUTES: ReadonlyMap<string, TkRoute> = new Map<string, TkRoute>([
  ["guide", { method: "GET", operate: readGuide, roles: EVERY_ROLE }],
  ["work/start", { method: "POST", operate: startWork, roles: EVERY_ROLE }],
  ["work/finish", { method: "POST", operate: finishWork, roles: EVERY_ROLE }],
  ["plan/load", { method: "GET", operate: loadPlan, roles: EVERY_ROLE }],
  ["plan/checkout", { method: "GET", operate: loadPlan, roles: EVERY_ROLE }],
  ["plan/save", { method: "POST", operate: savePlan, roles: ["planner"] }],
  ["question/add", { method: "POST", operate: addQuestion, roles: ["planner"] }],
  ["question/answer", { method: "POST", operate: answerQuestion, roles: ["planner"] }],
  ["step/update", { method: "POST", operate: updateStep, roles: ["implementer", "reviewer"] }],
  ["step/validate", { method: "POST", operate: validateStep, roles: ["verifier", "reviewer"] }],
]);

export { TK_ROUTES };
export type { TkRoute };
