import type { Actor, FindingAnswer, PlanAction, PlanFinding, PlanLifecycle } from "./contract.ts";

const ONE = 1;
const ZERO = 0;

type ValidationOutcome =
  | { readonly kind: "done"; readonly next: PlanLifecycle }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "stale"; readonly version: number };

function isOpenBlocker(finding: PlanFinding): boolean {
  return finding.level === "blocker" && finding.addressedRev === null && finding.ignoredReason === null;
}

function hasOpenBlocker(state: PlanLifecycle, rev: number): boolean {
  return state.validations.some(
    (validation) => validation.rev === rev && validation.findings.some((finding) => isOpenBlocker(finding)),
  );
}

function nextFindingNumber(state: PlanLifecycle, rev: number): number {
  let max = ZERO;
  for (const validation of state.validations) {
    if (validation.rev === rev) {
      for (const finding of validation.findings) {
        max = Math.max(max, finding.number);
      }
    }
  }
  return max;
}

function buildFindings(
  state: PlanLifecycle,
  rev: number,
  inputs: Extract<PlanAction, { kind: "validate" }>["findings"],
): PlanFinding[] {
  let next = nextFindingNumber(state, rev);
  return inputs.map((item) => {
    next += ONE;
    return {
      addressedRev: null,
      ignoredReason: null,
      level: item.level,
      number: next,
      rev,
      text: item.text,
    };
  });
}

function verdictFor(state: PlanLifecycle, rev: number, findings: readonly PlanFinding[]): "not_ready" | "ready" {
  if (hasOpenBlocker(state, rev) || findings.some((finding) => isOpenBlocker(finding))) {
    return "not_ready";
  }
  return "ready";
}

function recordValidation(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "validate" }>,
  { at, session }: { readonly at: string; readonly session: string },
): ValidationOutcome {
  if (state.currentWrittenBySession !== null && session === state.currentWrittenBySession) {
    return { kind: "refused", reason: "the writing session cannot validate its own revision" };
  }
  const duplicate = state.validations.some((item) => item.rev === state.plan.currentRev && item.session === session);
  if (duplicate) {
    return { kind: "refused", reason: "this session already validated the current revision" };
  }
  const findings = buildFindings(state, state.plan.currentRev, action.findings);
  return {
    kind: "done",
    next: {
      ...state,
      validations: [
        ...state.validations,
        {
          at,
          findings,
          rev: state.plan.currentRev,
          session,
          verdict: verdictFor(state, state.plan.currentRev, findings),
        },
      ],
    },
  };
}

function validateRevision(
  state: PlanLifecycle,
  action: Extract<PlanAction, { kind: "validate" }>,
  { at, by }: { readonly at: string; readonly by: Actor },
): ValidationOutcome {
  if (by.kind !== "agent" && by.kind !== "judge") {
    return { kind: "refused", reason: "only a session can validate" };
  }
  if (state.plan.currentRev <= ZERO) {
    return { kind: "refused", reason: "plan has no revision to validate" };
  }
  if (action.rev !== state.plan.currentRev) {
    return { kind: "stale", version: state.plan.currentRev };
  }
  return recordValidation(state, action, { at, session: by.sessionId });
}

function answerErrors(answers: readonly FindingAnswer[] | undefined): string[] {
  if (!answers) {
    return [];
  }
  const errors: string[] = [];
  for (const answer of answers) {
    if ("ignoredReason" in answer && answer.ignoredReason.trim() === "") {
      errors.push(`ignored finding ${String(answer.rev)}.${String(answer.number)} needs a reason`);
    }
  }
  return errors;
}

function hasNotReady(state: PlanLifecycle, rev: number): boolean {
  return state.validations.some((validation) => validation.rev === rev && validation.verdict === "not_ready");
}

function latestDecisionRev(state: PlanLifecycle): number {
  let latest = ZERO;
  for (const decision of state.decisions) {
    if (decision.rev !== null && decision.rev > latest) {
      latest = decision.rev;
    }
  }
  return latest;
}

const THREE = 3;

function escalationDue(state: PlanLifecycle): boolean {
  const current = state.plan.currentRev;
  if (current < THREE || current - latestDecisionRev(state) < THREE || !hasOpenBlocker(state, current)) {
    return false;
  }
  return [current, current - ONE, current - ONE - ONE].every((rev) => hasNotReady(state, rev));
}

export { answerErrors, escalationDue, hasNotReady, hasOpenBlocker, validateRevision };
