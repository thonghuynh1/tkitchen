import type { SessionId, UserId } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";

const PLAN_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/u;

export type PlanId = string & { readonly planIdBrand: "PlanId" };

export type PlanStatus = "draft" | "pending_approval" | "approved" | "skipped" | "closed";

export type Actor =
  | { readonly id: UserId; readonly kind: "owner" }
  | { readonly kind: "judge"; readonly onBehalfOf?: UserId; readonly sessionId: SessionId }
  | { readonly kind: "router" }
  | { readonly kind: "agent"; readonly sessionId: SessionId };

export interface PlanStepDraft {
  readonly dependsOn: readonly string[];
  readonly key: string;
  readonly repo: string | null;
  readonly substeps: readonly string[];
  readonly title: string;
}

export interface PlanDraft {
  readonly body: string;
  readonly steps: readonly PlanStepDraft[];
}

export interface Plan {
  readonly approvedRev: number | null;
  readonly cardId: CardId;
  readonly currentHash: string | null;
  readonly currentRev: number;
  readonly endedAt: string | null;
  readonly handedOverRev: number | null;
  readonly id: PlanId;
  readonly openedAt: string;
  readonly openedBy: string;
  readonly repo: string | null;
  readonly revision: PlanDraft | null;
  readonly skipReason: string | null;
  readonly status: PlanStatus;
}

export type SaveOutcome =
  | { readonly kind: "created" | "unchanged"; readonly rev: number }
  | { readonly currentRev: number; readonly kind: "conflict" }
  | { readonly errors: readonly string[]; readonly kind: "invalid" }
  | { readonly kind: "refused"; readonly reason: string };

export type ApplySaveOutcome =
  | { readonly kind: "created"; readonly next: Plan; readonly rev: number }
  | { readonly kind: "unchanged"; readonly rev: number }
  | { readonly currentRev: number; readonly kind: "conflict" }
  | { readonly errors: readonly string[]; readonly kind: "invalid" }
  | { readonly kind: "refused"; readonly reason: string };

export interface PlanOpenInput {
  readonly at: string;
  readonly by: Actor;
  readonly cardId: CardId;
  readonly id: PlanId;
  readonly repo: string | null;
}

export interface PlanSaveInput {
  readonly at: string;
  readonly baseRev: number;
  readonly by: Actor;
  readonly draft: PlanDraft;
  readonly incorporates: readonly number[];
  readonly planId: PlanId;
}

export interface PlanStore {
  readonly load: (planId: PlanId) => Plan | null;
  readonly open: (input: PlanOpenInput) => "opened" | "refused";
  readonly openPlanFor: (cardId: CardId) => Plan | null;
  readonly save: (input: PlanSaveInput) => SaveOutcome;
}

export interface PlanStoreFaults {
  readonly at: (point: "after-begin" | "before-commit" | "after-commit") => void;
}

export function isPlanId(value: string): value is PlanId {
  return PLAN_ID_PATTERN.test(value);
}
