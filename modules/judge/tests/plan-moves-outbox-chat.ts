import { CardService, isCardId } from "../../cards/index.ts";
import { ChatService, isChatEntryId } from "../../chat/index.ts";
import type { JudgeChatEntry, JudgeReplies } from "../index.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const ZERO = 0;
const ONE = 1;
const ID_PAD_LEN = 8;
const AT = "2026-12-08T00:00:00.000Z";
const OWNER = userIdFromGithub(ONE);
const OWNER_VIEWER = { isOwner: true, user: { githubId: ONE, id: OWNER, login: "owner" } };

type ReplyPostInput = JudgeReplies["post"] extends (input: infer Input) => unknown ? Readonly<Input> : never;
type ChatEntry = ReturnType<SqliteChatStore["listEntriesAfter"]>[number];
type ReadonlyChatEntry = Omit<Readonly<ChatEntry>, "waiter"> & {
  readonly waiter: Readonly<NonNullable<ChatEntry["waiter"]>> | null;
};

interface RealChatHarness {
  readonly cardId: CardId;
  readonly close: () => void;
  readonly linesBySeq: ReadonlyMap<number, Readonly<JudgeChatEntry>>;
  readonly replies: JudgeReplies;
  readonly waiterTexts: () => readonly string[];
}

function makeIds(): { readonly next: () => string } {
  let seq = ZERO;
  return {
    next: (): string => {
      seq += ONE;
      return `outbox-chat-${String(seq).padStart(ID_PAD_LEN, "0")}`;
    },
  };
}

function parseReplyRoot(replyToId: string | null): ChatEntryId | null {
  if (replyToId === null) {
    return null;
  }
  if (!isChatEntryId(replyToId)) {
    throw new Error("bad reply root");
  }
  return replyToId;
}

function parseReplyIds(
  cardKey: string,
  entryKey: string,
  replyKey: string | null,
): { readonly cardId: CardId; readonly id: ChatEntryId; readonly replyToId: ChatEntryId | null } {
  if (!isCardId(cardKey) || !isChatEntryId(entryKey)) {
    throw new Error("bad reply id");
  }
  return { cardId: cardKey, id: entryKey, replyToId: parseReplyRoot(replyKey) };
}

let dbCounter = ZERO;

function nextDbUri(): string {
  dbCounter += ONE;
  return `file:outbox-chat-${String(dbCounter)}?mode=memory&cache=shared`;
}

function openCardAndChat(): {
  readonly cardId: CardId;
  readonly cardStore: SqliteCardStore;
  readonly chat: ChatService;
  readonly chatStore: SqliteChatStore;
} {
  const dbUri = nextDbUri();
  const cardStore = new SqliteCardStore(dbUri);
  const chatStore = new SqliteChatStore(dbUri);
  const clock = { now: (): Date => new Date(AT) };
  const ids = makeIds();
  const created = new CardService({ clock, ids, store: cardStore }).createCard(OWNER_VIEWER, { title: "Outbox card" });
  if (!created.ok || !isCardId(created.card.id)) {
    throw new Error("failed to create outbox chat card");
  }
  const chat = new ChatService({ cards: cardStore, clock, ids, mailbox: chatStore, store: chatStore });
  return { cardId: created.card.id, cardStore, chat, chatStore };
}

function makeRealChatHarness(text: string): RealChatHarness {
  const { cardId, cardStore, chat, chatStore } = openCardAndChat();
  const posted = chat.postEntry(OWNER_VIEWER, { cardId, orderSlip: "slip-1", replyToId: null, text });
  if (!posted.ok) {
    throw new Error("failed to post owner entry");
  }
  const { entry } = posted;
  const linesBySeq = new Map<number, Readonly<JudgeChatEntry>>([
    [
      entry.seq,
      {
        at: entry.createdAt,
        authorId: OWNER,
        authorLogin: "owner",
        entryId: entry.id,
        replyToId: null,
        seq: entry.seq,
        text: entry.text,
      },
    ],
  ]);
  return {
    cardId,
    close: (): void => {
      chatStore.close();
      cardStore.close();
    },
    linesBySeq,
    replies: {
      post: (input: ReplyPostInput): "posted" | "archived" => {
        const outcome = chat.postWaiterEntry({
          ...parseReplyIds(input.cardId, input.id, input.replyToId),
          text: input.text,
        });
        if (outcome.ok) {
          return "posted";
        }
        return "archived";
      },
    },
    waiterTexts: (): readonly string[] =>
      chatStore
        .listEntriesAfter(cardId, ZERO)
        .filter((item: ReadonlyChatEntry) => item.authorId === "waiter")
        .map((item: ReadonlyChatEntry) => item.text),
  };
}

export { makeRealChatHarness };
