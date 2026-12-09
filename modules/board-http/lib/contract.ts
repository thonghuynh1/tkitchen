import type { CardId, CardService } from "../../cards/index.ts";
import type { ChatEntry, ChatEntryId, ChatService } from "../../chat/index.ts";
import type { IdentityService, UserId } from "../../identities/index.ts";
import type { PlanId, PlanStore, WorkRun } from "../../plans/index.ts";
import type { Clock } from "../../platform/index.ts";
import type { LiveHub } from "../../live/index.ts";

export interface BoardServerOptions {
  port: number;
  host: string;
  webRoot: string;
  publicUrl?: string | undefined;
  identities?: IdentityService | undefined;
  cards?: CardService | undefined;
  chat?: ChatService | undefined;
  live?: LiveHub | undefined;
  retryJudgePing?: ((cardId: CardId, entryId: ChatEntryId) => Promise<"retried" | "not-retryable">) | undefined;
  onCardArchived?: ((cardId: CardId) => void) | undefined;
  publishChatEntry?: ((entry: ChatEntry) => void) | undefined;
}

export interface BoardServer {
  url: string;
  publicUrl: string;
  close(): Promise<void>;
}

export interface TkAnswerClaim {
  readonly answer: string;
  readonly member: UserId;
  readonly number: number;
  readonly planId: PlanId;
  readonly run: WorkRun;
}

export interface TkServerOptions {
  readonly clock: Clock;
  readonly hasMemberAnswer: (claim: TkAnswerClaim) => boolean;
  readonly onWrite: (planId: PlanId) => void;
  readonly store: PlanStore;
}

export interface TkServer {
  readonly close: () => Promise<void>;
  readonly url: string;
}
