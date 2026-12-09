import type { CardId, CardService } from "../../../cards/index.ts";
import type { ChatEntry, ChatService } from "../../../chat/index.ts";
import type { Clock, Scheduler } from "../../../platform/index.ts";
import type { KitchenStore } from "../../../triggers/adapters.ts";
import { PlanRouter } from "../../../router/index.ts";
import type { PlanRouterNotes } from "../../../router/index.ts";
import type { SqliteChatStore } from "../../../chat/adapters.ts";
import type { SqlitePlanStore } from "../../../plans/adapters.ts";
import type { TkAnswerClaim } from "../../../board-http/index.ts";
import { chatRouterNotes } from "../../../router/adapters.ts";

const FIRST_SEQ = 0;

type ReadonlyChatEntry = Omit<Readonly<ChatEntry>, "waiter"> & {
  readonly waiter: Readonly<NonNullable<ChatEntry["waiter"]>> | null;
};

interface BoardPlanChatDeps {
  readonly cards?: CardService | undefined;
  readonly chat?: ChatService | undefined;
  readonly chatStore?: SqliteChatStore | undefined;
  readonly kitchenStore: Readonly<KitchenStore>;
  readonly planStore: SqlitePlanStore;
  readonly publishChatEntry?: ((entry: ReadonlyChatEntry) => void) | undefined;
}

interface BuildBoardPlanRouterInput {
  readonly chat?: ChatService | undefined;
  readonly clock: Readonly<Clock>;
  readonly kitchenStore: Readonly<KitchenStore>;
  readonly onError: (error: unknown) => void;
  readonly planStore: SqlitePlanStore;
  readonly publishChatEntry?: ((entry: ReadonlyChatEntry) => void) | undefined;
  readonly scheduler: Readonly<Scheduler>;
  readonly wakeDispatcher: () => void;
  readonly wakeJudge: () => void;
}

function neverMatches(): boolean {
  return false;
}

function ignoreNote(note: { readonly text: string }): void {
  if (note.text.length < FIRST_SEQ) {
    throw new Error("unreachable");
  }
}

function notesFor(
  chat: ChatService | undefined,
  publishChatEntry: ((entry: ReadonlyChatEntry) => void) | undefined,
): PlanRouterNotes {
  if (!chat) {
    return { post: ignoreNote };
  }
  return chatRouterNotes(chat, publishChatEntry);
}

function buildMemberAnswerCheck(
  planStore: SqlitePlanStore,
  cards: CardService | undefined,
  chatStore: SqliteChatStore | undefined,
): (claim: TkAnswerClaim) => boolean {
  if (!cards || !chatStore) {
    return neverMatches;
  }
  return (claim: TkAnswerClaim): boolean => {
    const plan = planStore.load(claim.planId);
    if (plan === null || !cards.listMemberIds(plan.cardId).includes(claim.member)) {
      return false;
    }
    return chatStore
      .listEntriesAfter(plan.cardId, FIRST_SEQ)
      .some(
        (entry: ReadonlyChatEntry): boolean => entry.authorId === claim.member && entry.text.includes(claim.answer),
      );
  };
}

function hasUnpostedSession(store: Readonly<KitchenStore>, cardId: CardId): boolean {
  for (const session of store.unpostedSessions()) {
    if (session.cardId === cardId) {
      return true;
    }
  }
  return false;
}

function buildBoardPlanRouter(input: BuildBoardPlanRouterInput): PlanRouter {
  return new PlanRouter({
    clock: input.clock,
    isHeld: (cardId): boolean => hasUnpostedSession(input.kitchenStore, cardId),
    notes: notesFor(input.chat, input.publishChatEntry),
    onError: input.onError,
    plans: input.planStore,
    scheduler: input.scheduler,
    triggers: input.kitchenStore,
    wakeDispatcher: input.wakeDispatcher,
    wakeJudge: input.wakeJudge,
  });
}

export { buildBoardPlanRouter, buildMemberAnswerCheck };
export type { BoardPlanChatDeps };
export type { PlanRouter } from "../../../router/index.ts";
