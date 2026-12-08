import type { RunAuthOutcome, RunTokenInput, WorkRole, WorkRun } from "../../modules/plans/index.ts";
import { planId } from "./plans-oracle.ts";

const OTHER_PLAN = planId("plan-9999");
const ROLES: readonly WorkRole[] = ["planner", "verifier", "implementer", "reviewer"];
const ROLE_CHOICES: readonly (WorkRole | null)[] = [null, ...ROLES];
const STEP_CHOICES: readonly (string | null)[] = [null, "alpha", "zeta"];
const UNUSED_STEP = "zeta";

interface AuthScope {
  readonly role: WorkRole | null;
  readonly stepKey: string | null;
}

type Authenticate = (input: RunTokenInput) => RunAuthOutcome;

function withRole(input: RunTokenInput, role: WorkRole | null): RunTokenInput {
  if (role === null) {
    return input;
  }
  return { ...input, role };
}

function withStep(input: RunTokenInput, stepKey: string | null): RunTokenInput {
  if (stepKey === null) {
    return input;
  }
  return { ...input, stepKey };
}

function scoped(input: RunTokenInput, scope: AuthScope): RunTokenInput {
  return withStep(withRole(input, scope.role), scope.stepKey);
}

function isActive(run: WorkRun): boolean {
  return run.status === "starting" || run.status === "running";
}

function roleMismatch(run: WorkRun, input: RunTokenInput): boolean {
  return typeof input.role === "string" && input.role !== run.role;
}

function stepMismatch(run: WorkRun, input: RunTokenInput): boolean {
  return typeof input.stepKey === "string" && input.stepKey !== run.stepKey;
}

function isForbidden(run: WorkRun, input: RunTokenInput): boolean {
  if (input.planId !== run.planId) {
    return true;
  }
  return roleMismatch(run, input) || stepMismatch(run, input);
}

function expectedAuth(run: WorkRun, input: RunTokenInput): RunAuthOutcome["kind"] {
  if (!isActive(run)) {
    return "unauthorized";
  }
  if (isForbidden(run, input)) {
    return "forbidden";
  }
  return "ok";
}

function wrongRoleFinding(run: WorkRun, token: string, authenticate: Authenticate): string | null {
  const other = ROLES.find((role) => role !== run.role);
  if (typeof other !== "string") {
    return null;
  }
  if (authenticate({ planId: run.planId, role: other, token }).kind === "ok") {
    return `INV-024 wrong-role token accepted for ${run.id}`;
  }
  return null;
}

function wrongStepFinding(run: WorkRun, token: string, authenticate: Authenticate): string | null {
  if (authenticate({ planId: run.planId, stepKey: UNUSED_STEP, token }).kind === "ok") {
    return `INV-024 wrong-step token accepted for ${run.id}`;
  }
  return null;
}

function ownScopeFinding(run: WorkRun, token: string, authenticate: Authenticate): string | null {
  const own = scoped({ planId: run.planId, token }, { role: run.role, stepKey: run.stepKey });
  if (authenticate(own).kind !== "ok") {
    return `INV-024 own-scope token refused for ${run.id}`;
  }
  return null;
}

function scopeFindings(run: WorkRun, token: string, authenticate: Authenticate): readonly string[] {
  const found = [
    wrongRoleFinding(run, token, authenticate),
    wrongStepFinding(run, token, authenticate),
    ownScopeFinding(run, token, authenticate),
  ];
  return found.filter((finding) => finding !== null);
}

function endedFinding(run: WorkRun, token: string, authenticate: Authenticate): string | null {
  if (!isActive(run) && authenticate({ planId: run.planId, token }).kind === "ok") {
    return `INV-026 ended run token still ok for ${run.id}`;
  }
  return null;
}

function crossPlanFinding(run: WorkRun, token: string, authenticate: Authenticate): string | null {
  if (authenticate({ planId: OTHER_PLAN, token }).kind === "ok") {
    return `INV-024 cross-plan token accepted for ${run.id}`;
  }
  return null;
}

function activeScopeFindings(run: WorkRun, token: string, authenticate: Authenticate): readonly string[] {
  if (isActive(run)) {
    return scopeFindings(run, token, authenticate);
  }
  return [];
}

function tokenFindings(run: WorkRun, token: string, authenticate: Authenticate): readonly string[] {
  const found = [crossPlanFinding(run, token, authenticate), endedFinding(run, token, authenticate)];
  return [...found.filter((finding) => finding !== null), ...activeScopeFindings(run, token, authenticate)];
}

export { OTHER_PLAN, ROLES, ROLE_CHOICES, STEP_CHOICES, expectedAuth, isActive, scoped, tokenFindings };
export type { AuthScope, Authenticate };
