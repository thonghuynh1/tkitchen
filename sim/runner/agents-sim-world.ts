import type { CardId } from "../../modules/cards/index.ts";
import { CardService } from "../../modules/cards/index.ts";
import { ChatService } from "../../modules/chat/index.ts";
import { KitchenStore } from "../../modules/triggers/adapters.ts";
import { OWNER_VIEWER } from "./agents-sim-ids.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import { SqliteCardStore } from "../../modules/cards/adapters.ts";
import { SqliteChatStore } from "../../modules/chat/adapters.ts";
import { SqliteIdentityStore } from "../../modules/identities/adapters.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { seedDirectory } from "./plans-storage.ts";

const ZERO = 0;
const ONE = 1;

interface AgentsStoreBundle {
  readonly cardStore: () => SqliteCardStore;
  readonly chat: () => ChatService;
  readonly chatStore: () => SqliteChatStore;
  readonly identities: () => SqliteIdentityStore;
  readonly kitchen: () => KitchenStore;
  readonly plans: () => SqlitePlanStore;
}

interface StorePaths {
  readonly boardPath: string;
  readonly dir: string;
  readonly kitchenPath: string;
}

function makeSeedDir(seed: number): StorePaths {
  const { dbPath, dir } = seedDirectory(seed);
  return { boardPath: `${dir}/board.db`, dir, kitchenPath: dbPath };
}

function openAgentsStores(
  paths: StorePaths,
  clock: () => VirtualSimClock,
  nextId: (prefix: string) => string,
): AgentsStoreBundle {
  const identities = new SqliteIdentityStore(paths.boardPath);
  const cardStore = new SqliteCardStore(paths.boardPath);
  const chatStore = new SqliteChatStore(paths.boardPath);
  const kitchen = new KitchenStore(paths.kitchenPath);
  const plans = new SqlitePlanStore(paths.kitchenPath);
  const chat = new ChatService({
    cards: cardStore,
    clock: { now: (): Date => clock().now() },
    ids: { next: (): string => nextId("ce") },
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

function closeOneStore(store: Readonly<{ readonly close: () => void }>): unknown {
  try {
    store.close();
    return null;
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    return error;
  }
}

function closeAgentsStores(stores: AgentsStoreBundle, seed: number): string | null {
  const open = [stores.plans(), stores.kitchen(), stores.chatStore(), stores.cardStore(), stores.identities()];
  let failed = ZERO;
  for (const store of open) {
    if (closeOneStore(store) !== null) {
      failed += ONE;
    }
  }
  if (failed > ZERO) {
    return `seed ${String(seed)}: store close failed (${String(failed)})`;
  }
  return null;
}

interface CreateCardInput {
  readonly cardKey: CardId;
  readonly clock: () => VirtualSimClock;
  readonly stores: AgentsStoreBundle;
  readonly title: string;
}

function createSimCard(input: CreateCardInput): CardId {
  const cards = new CardService({
    clock: { now: (): Date => input.clock().now() },
    ids: { next: (): string => input.cardKey },
    store: input.stores.cardStore(),
  });
  const created = cards.createCard(OWNER_VIEWER, { title: input.title });
  if (!created.ok) {
    throw new Error(`failed to create card ${input.cardKey}`);
  }
  return created.card.id;
}

export {
  plansSimRootEmpty as agentsSimRootEmpty,
  forcePlanPendingApproval,
  removeFailure as removeSeedDir,
} from "./plans-storage.ts";
export { closeAgentsStores, createSimCard, makeSeedDir, openAgentsStores };
export type { AgentsStoreBundle, StorePaths };
