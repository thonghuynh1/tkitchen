import type { ChatEntry, ChatService } from "../chat/index.ts";
import type { PlanRouterNotes } from "./lib/contract.ts";

type ReadonlyChatEntry = Omit<Readonly<ChatEntry>, "waiter"> & {
  readonly waiter: Readonly<NonNullable<ChatEntry["waiter"]>> | null;
};

export function chatRouterNotes(
  chat: Pick<ChatService, "postWaiterEntry">,
  publishChatEntry?: (entry: ReadonlyChatEntry) => void,
): PlanRouterNotes {
  return {
    post: (input) => {
      const outcome = chat.postWaiterEntry({
        cardId: input.cardId,
        id: input.id,
        replyToId: null,
        text: input.text,
      });
      if (outcome.ok && outcome.inserted && publishChatEntry) {
        publishChatEntry(outcome.entry);
      }
    },
  };
}
