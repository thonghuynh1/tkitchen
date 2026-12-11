import type { PlanId, RunId, WorkId } from "./ids.ts";

export type WorkRole = "planner" | "verifier" | "implementer" | "reviewer";

export type WorkStatus = "requested" | "starting" | "running" | "finished" | "failed";

export type RunStatus = "starting" | "running" | "finished" | "failed";

export type RunOutcome = "clean" | "concern" | "failed";

export interface WorkRequest {
  readonly brief: string | null;
  readonly executor: string | null;
  readonly id: WorkId;
  readonly planId: PlanId;
  readonly requestedAt: string;
  readonly requestedBy: string;
  readonly resumeFrom: string | null;
  readonly rev: number;
  readonly role: WorkRole;
  readonly status: WorkStatus;
  readonly stepKey: string | null;
}

export interface WorkRun {
  readonly concern: string | null;
  readonly endedAt: string | null;
  readonly handle: string | null;
  readonly id: RunId;
  readonly outcome: RunOutcome | null;
  readonly planId: PlanId;
  readonly questionsAtEnd: number | null;
  readonly questionsAtStart: number;
  readonly role: WorkRole;
  readonly sessionFile: string | null;
  readonly startedAt: string;
  readonly status: RunStatus;
  readonly stepKey: string | null;
  readonly triggerEmittedAt: string | null;
  readonly workId: WorkId;
}

export interface EnqueueWorkInput {
  readonly at: string;
  readonly brief: string | null;
  readonly executor: string | null;
  readonly id: WorkId;
  readonly planId: PlanId;
  readonly requestedBy: string;
  readonly resumeFrom: string | null;
  readonly rev: number;
  readonly role: WorkRole;
  readonly stepKey: string | null;
}

export type EnqueueWorkOutcome =
  | { readonly kind: "queued" | "existing"; readonly work: WorkRequest }
  | { readonly kind: "refused"; readonly reason: string };

export interface ClaimWorkInput {
  readonly at: string;
  readonly maxRuns: number;
  readonly runId: RunId;
  readonly token: string;
}

export type ClaimWorkOutcome =
  | { readonly kind: "claimed"; readonly run: WorkRun; readonly work: WorkRequest }
  | { readonly kind: "none" }
  | { readonly kind: "full" };

export type RunAuthOutcome =
  | { readonly kind: "ok"; readonly run: WorkRun }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" };

export type WorkPauseScope = "host" | "card";

export interface WorkPauseInput {
  readonly key: string;
  readonly reason: string;
  readonly scope: WorkPauseScope;
}

export interface WorkPause {
  readonly at: string;
  readonly key: string;
  readonly liftedAt: string | null;
  readonly reason: string;
  readonly scope: WorkPauseScope;
}

export interface FinishRunInput {
  readonly at: string;
  readonly concern: string | null;
  readonly outcome: RunOutcome;
  readonly runId: RunId;
  readonly sessionFile?: string | null;
}

export interface FinishRunAndPauseInput extends FinishRunInput {
  readonly pause: WorkPauseInput | null;
}

export interface StartRunInput {
  readonly at: string;
  readonly handle: string | null;
  readonly sessionFile: string | null;
}

export interface RunTokenInput {
  readonly planId: PlanId;
  readonly role?: WorkRole;
  readonly stepKey?: string;
  readonly token: string;
}

export interface StoredSessionFacts {
  readonly contextTokens: number | null;
  readonly executor: string | null;
  readonly model: string | null;
  readonly runId: RunId;
  readonly sessionKey: string | null;
}

export interface StoreSessionInput {
  readonly contextTokens: number;
  readonly executor: string;
  readonly model: string;
  readonly raw: Readonly<Uint8Array>;
  readonly runId: RunId;
  readonly sessionKey: string;
}

export interface PlanStoreFaults {
  readonly at: (point: "after-begin" | "before-commit" | "after-commit") => void;
}
