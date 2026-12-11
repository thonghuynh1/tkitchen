import type {
  ActOutcome,
  EnqueueWorkInput,
  EnqueueWorkOutcome,
  PlanActInput,
  PlanId,
  PlanOpenInput,
  PlanState,
  StoredSessionFacts,
} from "../../plans/index.ts";
import type {
  BoardTrigger,
  DispatcherTrigger,
  JudgeDisposition,
  JudgeSessionRow,
  PingAnswerRow,
} from "../../triggers/index.ts";
import type { UserId } from "../../identities/index.ts";

export type JudgeChatMove =
  | { readonly kind: "reply"; readonly to: number; readonly text: string }
  | { readonly kind: "escalate"; readonly to: number; readonly reason: string };

export type JudgePlanMove =
  | { readonly kind: "plan"; readonly to?: number; readonly brief?: string }
  | { readonly kind: "revise"; readonly brief?: string }
  | { readonly kind: "replan"; readonly to: number; readonly brief?: string }
  | { readonly kind: "instruct"; readonly stepKey: string; readonly brief?: string }
  | { readonly kind: "rework"; readonly stepKey: string; readonly brief?: string }
  | {
      readonly kind: "question";
      readonly text: string;
      readonly options: readonly string[];
      readonly recommended?: string | null;
      readonly assumption?: string | null;
    }
  | {
      readonly kind: "answer";
      readonly to: number;
      readonly number: number;
      readonly answer: string;
    }
  | {
      readonly kind: "decide_escalation";
      readonly reason: "revise" | "submit";
      readonly to: number;
    }
  | {
      readonly kind: "unpause";
      readonly to: number;
    };

export type JudgeMove = JudgeChatMove | JudgePlanMove;

export interface JudgePlans {
  readonly act: (input: PlanActInput) => ActOutcome;
  readonly enqueueWork: (input: EnqueueWorkInput) => EnqueueWorkOutcome;
  readonly hasActivePause?: (card: string) => boolean;
  readonly lastFinishedPlannerSession?: (planId: PlanId) => StoredSessionFacts | null;
  readonly liftPauses?: (card: string, at: string, liftKey?: string) => boolean;
  readonly loadState?: (planId: PlanId) => PlanState | null;
  readonly loadStateForCard: (card: string) => PlanState | null;
  readonly open: (input: PlanOpenInput) => "opened" | "refused";
  readonly onReplayed?: (card: string) => void;
  readonly onWorkQueued?: () => void;
  readonly resumeCapTokens?: number;
  readonly runnerProgram?: string;
}

export type JudgeReadiness = { ready: true; model: string; contextWindow: number } | { ready: false; reason: string };

export interface JudgeSummary {
  readonly text: string;
  readonly uptoSeq: number;
}

export interface JudgeMeter {
  readonly spend: (tokens: number) => void;
  readonly spent: () => number;
}

export interface JudgeGrant {
  readonly budgetTokens: number;
  readonly cardKey: string;
  readonly expiresAt: string;
  readonly meter: JudgeMeter;
  readonly planId: PlanId | null;
  readonly sessionKey: string;
}

export interface JudgeChatRefusal {
  readonly refused: string;
}

export type JudgeChatReading = readonly Readonly<JudgeChatEntry>[] | JudgeChatRefusal;

export interface JudgeChatTools {
  readonly checkDecide: () => JudgeChatRefusal | null;
  readonly readChat: (beforeSeq: number) => JudgeChatReading;
  readonly searchChat: (query: string) => JudgeChatReading;
}

export interface JudgeInput {
  readonly sessionId: string;
  readonly cardId: string;
  readonly chatTools: JudgeChatTools;
  readonly hasActivePause?: boolean;
  readonly mustSummarize: boolean;
  readonly prompt: string;
  readonly pingSeqs: number[];
  readonly planState?: PlanState | null;
  readonly ownerId?: UserId | null;
  readonly pingAuthors?: ReadonlyMap<number, string>;
}

export type JudgeOutcome =
  | {
      readonly ok: true;
      readonly moves: readonly JudgeMove[];
      readonly summary?: string | null;
      readonly tokens: number | null;
      readonly sessionFile: string | null;
    }
  | {
      readonly ok: false;
      readonly reason: "error" | "no-decide" | "aborted";
      readonly detail: string;
      readonly missingSummary?: boolean;
      readonly sessionFile: string | null;
    };

export interface JudgeStore {
  takeHold(card: string, token: string, at: string): boolean;
  releaseHold(card: string, token: string): void;
  startSession(input: {
    readonly id: string;
    readonly cardId: string;
    readonly triggerIds: string[];
    readonly startedAt: string;
    readonly deadlineAt: string;
  }): void;
  applyJudgment(input: {
    readonly sessionId: string;
    readonly token: string;
    readonly movesJson: string;
    readonly triggerIds: string[];
    readonly dispositions: JudgeDisposition[];
    readonly tokens: number | null;
    readonly sessionFile: string | null;
    readonly summary?: JudgeSummary | null;
    readonly planId?: PlanId | null;
    readonly now: string;
  }): "applied" | "refused";
  readonly lastSummary: (cardKey: string) => JudgeSummary | null;
  readonly saveSummary: (
    input: Readonly<{ cardKey: string; sessionKey: string; summary: JudgeSummary; at: string }>,
  ) => void;
  failSession(input: {
    readonly sessionId: string;
    readonly token: string;
    readonly failure: string;
    readonly reason: string;
    readonly endedAt: string;
  }): void;
  markNotAnswered(input: { readonly triggerIds: string[]; readonly cardId: string; readonly reason: string }): void;
  clearNotAnswered(trigger: string): boolean;
  eligiblePings(): BoardTrigger[];
  readonly eligibleDispatcherTriggers?: () => DispatcherTrigger[];
  unpostedSessions(): JudgeSessionRow[];
  markPosted(session: string, posted: "posted" | "suppressed", at: string): void;
  startsSince(card: string, since: string): number;
  pingAnswers(): PingAnswerRow[];
  recoverAtStart(now: string): void;
  abandonRunning(sessionIds: string[], now: string): void;
}

export interface JudgeRunner {
  check(): Promise<JudgeReadiness>;
  run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome>;
}

export interface JudgeLabels {
  setAnswer(
    cardKey: string,
    entryKey: string,
    answer: "thinking" | "replied" | "not_answered" | null,
    reason: string | null,
  ): void;
}

export interface JudgeReplies {
  post(input: { id: string; cardId: string; replyToId: string | null; text: string }): "posted" | "archived";
}

export interface JudgeCards {
  isLive(cardKey: string): boolean;
}

export interface JudgeChatEntry {
  entryId: string;
  seq: number;
  authorId?: UserId | "waiter";
  authorLogin: string;
  at: string;
  replyToId: string | null;
  text: string;
}

export interface JudgeChat {
  lines(cardKey: string): JudgeChatEntry[];
  readonly readBefore: (cardKey: string, beforeSeq: number, limit: number) => JudgeChatEntry[];
  readonly search: (cardKey: string, query: string, limit: number) => JudgeChatEntry[];
}

export interface JudgeOwner {
  login(): string | null;
  readonly id?: UserId | null;
}

export interface JudgeCaps {
  maxParallel: number;
  maxPerHour: number;
  timeoutMs: number;
}
