import {
  CHAT_ID_OFFSET,
  GITHUB_OWNER_ID,
  OWNER,
  PAD_EIGHT,
  PLAN_A,
  PLAN_B,
  ZERO,
  asCardId,
} from "./plans-move-e2e-types.ts";
import type { CardId, ChatEntryId, TriggerKey } from "./plans-move-e2e-types.ts";
import { CardService } from "../../modules/cards/index.ts";
import { ChatService } from "../../modules/chat/index.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import { SqliteCardStore } from "../../modules/cards/adapters.ts";
import { SqliteChatStore } from "../../modules/chat/adapters.ts";
import { SqliteIdentityStore } from "../../modules/identities/adapters.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import { waiterPing } from "../../modules/waiter/index.ts";

interface StoreBundle {
  readonly cardStore: () => SqliteCardStore;
  readonly chat: () => ChatService;
  readonly chatStore: () => SqliteChatStore;
  readonly identities: () => SqliteIdentityStore;
  readonly kitchen: () => KitchenStore;
  readonly plans: () => SqlitePlanStore;
}

interface StorePaths {
  readonly boardPath: string;
  readonly kitchenPath: string;
}

interface BoardBootstrap {
  readonly cardId: CardId;
  readonly pingEntryId: ChatEntryId;
  readonly pingTriggerId: TriggerKey;
}

interface BoardClock {
  readonly currentClockStep: () => number;
  readonly nextIso: () => string;
}

const OWNER_VIEWER = {
  isOwner: true,
  user: { githubId: GITHUB_OWNER_ID, id: OWNER, login: "owner" },
} as const;

function makeBoardClock(clock: BoardClock): { readonly now: () => Date } {
  return { now: (): Date => new Date(Date.parse(clock.nextIso())) };
}

function openE2eStores(paths: Readonly<StorePaths>, clock: BoardClock): StoreBundle {
  const identities = new SqliteIdentityStore(paths.boardPath);
  const cardStore = new SqliteCardStore(paths.boardPath);
  const chatStore = new SqliteChatStore(paths.boardPath);
  const kitchen = new KitchenStore(paths.kitchenPath);
  const plans = new SqlitePlanStore(paths.kitchenPath);
  const chat = new ChatService({
    cards: cardStore,
    clock: makeBoardClock(clock),
    ids: {
      next: (): string => `chatentry${String(clock.currentClockStep() + CHAT_ID_OFFSET).padStart(PAD_EIGHT, "0")}`,
    },
    mailbox: chatStore,
    store: chatStore,
  });
  return {
    cardStore: (): SqliteCardStore => cardStore,
    chat: (): ChatService => chat,
    chatStore: (): SqliteChatStore => chatStore,
    identities: (): SqliteIdentityStore => identities,
    kitchen: (): KitchenStore => kitchen,
    plans: (): SqlitePlanStore => plans,
  };
}

function closeE2eStores(stores: StoreBundle): void {
  const failures: unknown[] = [];
  const open = [stores.plans(), stores.kitchen(), stores.chatStore(), stores.cardStore(), stores.identities()];
  for (const store of open) {
    try {
      store.close();
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      failures.push(error);
    }
  }
  if (failures.length > ZERO) {
    throw new AggregateError(failures, "a store failed to close");
  }
}

function closeSeedStores(stores: StoreBundle, seed: number): string | null {
  try {
    closeE2eStores(stores);
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    return `seed ${String(seed)}: a store failed to close: ${String(error)}`;
  }
  return null;
}

function createSeedCard(stores: StoreBundle, seed: number, clock: BoardClock): CardId {
  const cards = new CardService({
    clock: makeBoardClock(clock),
    ids: { next: (): string => `carde2e${String(seed).padStart(PAD_EIGHT, "0")}` },
    store: stores.cardStore(),
  });
  const created = cards.createCard(OWNER_VIEWER, { title: "DST Card" });
  if (!created.ok) {
    throw new Error("failed to create DST card");
  }
  return asCardId(created.card.id);
}

function postSeedPing(
  stores: StoreBundle,
  cardId: CardId,
  seed: number,
): { readonly pingEntryId: ChatEntryId; readonly pingTriggerId: TriggerKey } {
  const posted = stores.chat().postEntry(OWNER_VIEWER, {
    cardId,
    orderSlip: `slip-e2e-${String(seed)}`,
    replyToId: null,
    text: "@waiter draft a plan",
  });
  if (!posted.ok) {
    throw new Error("failed to post DST ping");
  }
  const ping = waiterPing(
    {
      attempts: ZERO,
      authorId: OWNER,
      cardId,
      createdAt: posted.entry.createdAt,
      dueAt: posted.entry.createdAt,
      entryId: posted.entry.id,
      seq: posted.entry.seq,
      status: "pending",
      text: posted.entry.text,
    },
    "sim-host",
  );
  stores.kitchen().insertEvent(ping);
  return { pingEntryId: posted.entry.id, pingTriggerId: ping.id };
}

function openSeedPlans(stores: StoreBundle, cardId: CardId, opts: Readonly<{ at: string; seed: number }>): void {
  const plans = stores.plans();
  plans.open({ at: opts.at, by: { id: OWNER, kind: "owner" }, cardId, id: PLAN_A, repo: null });
  plans.open({
    at: opts.at,
    by: { id: OWNER, kind: "owner" },
    cardId: asCardId(`cardother${String(opts.seed).padStart(PAD_EIGHT, "0")}`),
    id: PLAN_B,
    repo: null,
  });
}

function bootstrapE2eBoard(stores: StoreBundle, seed: number, clock: BoardClock): BoardBootstrap {
  const at = clock.nextIso();
  stores.identities().upsertUser(OWNER_VIEWER.user, Date.parse(at));
  const cardId = createSeedCard(stores, seed, clock);
  const { pingEntryId, pingTriggerId } = postSeedPing(stores, cardId, seed);
  openSeedPlans(stores, cardId, { at, seed });
  return { cardId, pingEntryId, pingTriggerId };
}

export { bootstrapE2eBoard, closeE2eStores, closeSeedStores, makeBoardClock, openE2eStores };
export type { BoardBootstrap, BoardClock, StoreBundle, StorePaths };
