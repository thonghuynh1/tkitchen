export type PlanFindingLevel = "blocker" | "warning";

export interface PlanFinding {
  readonly addressedRev: number | null;
  readonly ignoredReason: string | null;
  readonly level: PlanFindingLevel;
  readonly number: number;
  readonly rev: number;
  readonly text: string;
}

export interface PlanFindingInput {
  readonly level: PlanFindingLevel;
  readonly text: string;
}

export type FindingAnswer =
  | { readonly addressed: true; readonly number: number; readonly rev: number }
  | { readonly ignoredReason: string; readonly number: number; readonly rev: number };

export interface PlanValidation {
  readonly at: string;
  readonly findings: readonly PlanFinding[];
  readonly rev: number;
  readonly session: string;
  readonly verdict: "ready" | "not_ready";
}

export type PlanDecisionKind =
  | "approve"
  | "reject"
  | "force_submit"
  | "hand_over"
  | "skip"
  | "close"
  | "decide_escalation";

export interface PlanDecision {
  readonly at: string;
  readonly by: string;
  readonly kind: PlanDecisionKind;
  readonly reason: string | null;
  readonly rev: number | null;
  readonly seq: number;
}
