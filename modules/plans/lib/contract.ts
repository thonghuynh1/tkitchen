import type {
  ClaimWorkInput,
  ClaimWorkOutcome,
  EnqueueWorkInput,
  EnqueueWorkOutcome,
  FinishRunAndPauseInput,
  FinishRunInput,
  RunAuthOutcome,
  RunTokenInput,
  StartRunInput,
  StoreSessionInput,
  StoredSessionFacts,
  WorkPause,
  WorkRequest,
  WorkRun,
} from "./work-contract.ts";
import type { FindingAnswer, PlanDecision, PlanFindingInput, PlanValidation } from "./findings-contract.ts";
import type { PlanId, RunId } from "./ids.ts";
import type { SessionId, UserId } from "../../identities/index.ts";
import type { CardId } from "../../cards/index.ts";

export type {
  FindingAnswer,
  PlanDecision,
  PlanDecisionKind,
  PlanFinding,
  PlanFindingInput,
  PlanFindingLevel,
  PlanValidation,
} from "./findings-contract.ts";

export type { PlanId, RunId, WorkId } from "./ids.ts";
export type {
  ClaimWorkInput,
  ClaimWorkOutcome,
  EnqueueWorkInput,
  EnqueueWorkOutcome,
  FinishRunAndPauseInput,
  FinishRunInput,
  PlanStoreFaults,
  RunAuthOutcome,
  RunOutcome,
  RunStatus,
  RunTokenInput,
  StartRunInput,
  StoreSessionInput,
  StoredSessionFacts,
  WorkPause,
  WorkPauseInput,
  WorkPauseScope,
  WorkRequest,
  WorkRole,
  WorkRun,
  WorkStatus,
} from "./work-contract.ts";

export type PlanStatus = "draft" | "pending_approval" | "approved" | "skipped" | "closed";

export type Actor =
  | { readonly id: UserId; readonly kind: "owner" }
  | {
      readonly kind: "judge";
      readonly onBehalfOf?: UserId;
      readonly onBehalfOfOwner?: boolean;
      readonly sessionId: SessionId;
    }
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

export interface AnswerRead {
  readonly answer: string;
  readonly number: number;
}

export interface PlanSaveInput {
  readonly answers?: readonly FindingAnswer[];
  readonly answersRead?: readonly AnswerRead[];
  readonly at: string;
  readonly baseRev: number;
  readonly by: Actor;
  readonly draft: PlanDraft;
  readonly incorporates: readonly number[];
  readonly planId: PlanId;
}

export type StepStatus =
  | "pending"
  | "in_progress"
  | "ready_for_review"
  | "in_review"
  | "changes_requested"
  | "awaiting_merge"
  | "done"
  | "failed";

export interface StepRun {
  readonly key: string;
  readonly notes: string | null;
  readonly prUrl: string | null;
  readonly releases: number;
  readonly reviewSession: string | null;
  readonly session: string | null;
  readonly status: StepStatus;
  readonly verdicts: number;
  readonly version: number;
}

export interface PlanQuestion {
  readonly answer: string | null;
  readonly answeredAt: string | null;
  readonly answeredBy: string | null;
  readonly assumption: string | null;
  readonly incorporatedIn: number | null;
  readonly number: number;
  readonly options: readonly string[];
  readonly recommended: string | null;
  readonly text: string;
}

export interface PlanLifecycle {
  readonly currentWrittenBySession: string | null;
  readonly decisions: readonly PlanDecision[];
  readonly handedSteps: readonly PlanStepDraft[];
  readonly plan: Plan;
  readonly questions: readonly PlanQuestion[];
  readonly stepRuns: readonly StepRun[];
  readonly validations: readonly PlanValidation[];
}

export type PlanAction =
  | { readonly kind: "submit" }
  | { readonly kind: "approve"; readonly rev: number }
  | { readonly kind: "reject"; readonly rev: number }
  | { readonly kind: "hand_over"; readonly rev: number }
  | { readonly kind: "skip"; readonly reason: string }
  | { readonly kind: "close" }
  | { readonly kind: "force_submit" }
  | { readonly decision: "revise" | "submit"; readonly kind: "decide_escalation" }
  | {
      readonly assumption?: string | null;
      readonly kind: "question";
      readonly options: readonly string[];
      readonly recommended?: string | null;
      readonly text: string;
    }
  | { readonly answer: string; readonly kind: "answer"; readonly number: number }
  | {
      readonly findings: readonly PlanFindingInput[];
      readonly kind: "validate";
      readonly rev: number;
    };

export type StepAction =
  | { readonly kind: "start" }
  | { readonly kind: "submit_for_review"; readonly prUrl: string }
  | { readonly kind: "review_start" }
  | { readonly kind: "request_changes" }
  | { readonly kind: "approve_review" }
  | { readonly kind: "comment_review" }
  | { readonly kind: "feedback" }
  | { readonly kind: "rework" }
  | { readonly kind: "merged" }
  | { readonly kind: "fail" }
  | { readonly kind: "release" }
  | { readonly kind: "retry" };

export type ActOutcome =
  | { readonly kind: "done"; readonly plan: Plan }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "stale"; readonly version: number };

export interface PlanActInput {
  readonly action: PlanAction;
  readonly at: string;
  readonly by: Actor;
  readonly planId: PlanId;
}

export interface StepActInput {
  readonly action: StepAction;
  readonly at: string;
  readonly by: Actor;
  readonly expectedVersion: number;
  readonly key: string;
  readonly planId: PlanId;
}

export type PlanState = PlanLifecycle;

export type NextActionKind =
  | "answer_question"
  | "approve"
  | "decide_escalation"
  | "plan"
  | "revise"
  | "verify"
  | "submit"
  | "hand_over"
  | "implement"
  | "review"
  | "rework"
  | "merge"
  | "step_failed"
  | "close";

export interface NextAction {
  readonly kind: NextActionKind;
  readonly question?: number;
  readonly stepKey?: string;
  readonly takenBy: "person" | "router" | "judge";
}

export interface PlanView {
  readonly actions: readonly NextAction[];
  readonly plan: Plan;
  readonly questions: readonly PlanQuestion[];
  readonly revision: PlanDraft | null;
  readonly steps: readonly { readonly def: PlanStepDraft; readonly run: StepRun }[];
  readonly validation: readonly PlanValidation[];
}

export interface PlanStore {
  readonly act: (input: PlanActInput) => ActOutcome;
  readonly authenticateRunToken: (input: RunTokenInput) => RunAuthOutcome;
  readonly claimNextWork: (input: ClaimWorkInput) => ClaimWorkOutcome;
  readonly consecutiveCardFailures: (cardId: CardId) => number;
  readonly enqueueWork: (input: EnqueueWorkInput) => EnqueueWorkOutcome;
  readonly failOrphanedRuns: (at: string) => readonly WorkRun[];
  readonly finishRun: (input: FinishRunInput) => boolean;
  readonly finishRunAndPause: (input: FinishRunAndPauseInput) => boolean;
  readonly lastFinishedPlannerSession: (planId: PlanId) => StoredSessionFacts | null;
  readonly liftPauses: (cardId: CardId, at: string, liftKey?: string) => boolean;
  readonly listActivePauses: (cardId?: CardId) => readonly WorkPause[];
  readonly listActiveRuns: () => readonly WorkRun[];
  readonly listRuns: (planId: PlanId) => readonly WorkRun[];
  readonly listRunsToAnnounce: () => readonly WorkRun[];
  readonly listWork: (planId: PlanId) => readonly WorkRequest[];
  readonly load: (planId: PlanId) => Plan | null;
  readonly loadState: (planId: PlanId) => PlanState | null;
  readonly markTriggerEmitted: (runId: RunId, at: string) => boolean;
  readonly open: (input: PlanOpenInput) => "opened" | "refused";
  readonly openPlanFor: (cardId: CardId) => Plan | null;
  readonly readRunSession: (runId: RunId) => Uint8Array | null;
  readonly recordRunHandle: (runId: RunId, handle: string) => boolean;
  readonly save: (input: PlanSaveInput) => SaveOutcome;
  readonly startRun: (runId: RunId, input: StartRunInput) => boolean;
  readonly stepAct: (input: StepActInput) => ActOutcome;
  readonly storeRunSession: (input: StoreSessionInput) => boolean;
  readonly view: (cardId: CardId) => PlanView | null;
}
