import type { CardId } from "../../cards/index.ts";
import type { SqliteChatStore } from "../../chat/adapters.ts";
import { isChatEntryId } from "../../chat/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const BOB = 2;
const ID_WIDTH = 4;
const START = 0;
const STEP = 1;

interface PosterDeps {
  readonly cardId: CardId;
  readonly clock: { readonly now: () => Date };
  readonly store: SqliteChatStore;
}

export function chatPoster(deps: Readonly<PosterDeps>): (text: string, cardKey?: CardId) => number {
  let posted = START;
  return (text: string, cardKey: CardId = deps.cardId): number => {
    posted += STEP;
    const id = `chat-entry-${String(posted).padStart(ID_WIDTH, "0")}`;
    if (!isChatEntryId(id)) {
      throw new TypeError("bad entry id");
    }
    return deps.store.appendEntry({
      authorId: userIdFromGithub(BOB),
      authorLogin: "bob",
      cardId: cardKey,
      createdAt: deps.clock.now().toISOString(),
      id,
      mentionsWaiter: false,
      orderSlip: `chat-slip-${String(posted)}`,
      replyToId: null,
      text,
    }).seq;
  };
}
