import type { Clock, Scheduler } from "../../platform/index.ts";
import type { PlanId, PlanStore, RunId, RunOutcome, WorkId, WorkRole } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";

export interface RunSpec {
  readonly brief: string | null;
  readonly model: string | null;
  readonly planId: PlanId;
  readonly prompt: string;
  readonly resumeFrom: string | null;
  readonly role: WorkRole;
  readonly runId: RunId;
  readonly stepKey: string | null;
  readonly tkUrl: string;
  readonly token: string;
  readonly tools: readonly string[];
  readonly workId: WorkId;
}

export type RunLiveness = "running" | "exited";

export interface RunCheck {
  readonly errorText: string | null;
  readonly exitCode: number | null;
  readonly liveness: RunLiveness;
}

export interface RunHandle {
  readonly handle: string;
}

export interface RunLauncher {
  readonly checkRun: (handle: string) => Promise<RunCheck>;
  readonly startRun: (spec: RunSpec) => Promise<RunHandle>;
  readonly stopRun: (handle: string) => Promise<void>;
}

export interface MintedRun {
  readonly runId: RunId;
  readonly token: string;
}

export type RunMint = () => MintedRun;

export interface RunFinishedFacts {
  readonly at: string;
  readonly cardId: CardId;
  readonly concern: string | null;
  readonly machine: string;
  readonly outcome: RunOutcome;
  readonly planId: PlanId;
  readonly role: WorkRole;
  readonly runId: RunId;
  readonly stepKey: string | null;
  readonly workId: WorkId;
}

export interface RunAnnouncer {
  readonly announce: (facts: RunFinishedFacts) => void;
}

export interface DispatcherNote {
  readonly cardId: CardId;
  readonly id: ChatEntryId;
  readonly text: string;
}

export interface DispatcherNotes {
  readonly post: (note: DispatcherNote) => void;
}

export type DispatcherStore = Pick<
  PlanStore,
  | "claimNextWork"
  | "consecutiveCardFailures"
  | "failOrphanedRuns"
  | "finishRun"
  | "finishRunAndPause"
  | "listActiveRuns"
  | "listRunsToAnnounce"
  | "load"
  | "markTriggerEmitted"
  | "recordRunHandle"
>;

export interface DispatcherDeps {
  readonly announcer: RunAnnouncer;
  readonly clock: Clock;
  readonly launcher: RunLauncher;
  readonly machine: string;
  readonly maxRuns: number;
  readonly mint: RunMint;
  readonly notes?: DispatcherNotes | undefined;
  readonly onError: (error: unknown) => void;
  readonly onTrigger: () => void;
  readonly runModel?: string | null;
  readonly scheduler: Scheduler;
  readonly store: DispatcherStore;
  readonly tkUrl: string;
}
