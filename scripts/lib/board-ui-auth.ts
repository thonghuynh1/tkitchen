import type { GitHubProfile, IdentityUser } from "../../modules/identities/index.ts";
import { IdentityService, isSessionId, normalizeOwnerId } from "../../modules/identities/index.ts";
import { SystemClock, SystemIds } from "../../modules/platform/adapters.ts";
import { CardService } from "../../modules/cards/index.ts";
import { ChatService } from "../../modules/chat/index.ts";
import { SqliteCardStore } from "../../modules/cards/adapters.ts";
import { SqliteChatStore } from "../../modules/chat/adapters.ts";
import { SqliteIdentityStore } from "../../modules/identities/adapters.ts";

const OWNER_GITHUB_NUM = 424_242;
const DAY_MS = 86_400_000;
const SESSION_TOKEN = "tkcdpuipropsession0001";

interface SeededBoardDeps {
  readonly cards: CardService;
  readonly chat: ChatService;
  readonly closeStores: () => void;
  readonly identities: IdentityService;
  readonly sessionToken: string;
}

function createIdentityDeps(dbPath: string): {
  readonly identities: IdentityService;
  readonly identityStore: SqliteIdentityStore;
  readonly owner: IdentityUser;
} {
  const ownerKey = normalizeOwnerId(String(OWNER_GITHUB_NUM));
  if (ownerKey === null || !isSessionId(SESSION_TOKEN)) {
    throw new Error("Invalid seed owner or session token");
  }
  const identityStore = new SqliteIdentityStore(dbPath);
  const now = Date.now();
  const owner: IdentityUser = { githubId: OWNER_GITHUB_NUM, id: ownerKey, login: "ui-prop-owner" };
  identityStore.upsertUser(owner, now);
  identityStore.createSession({ createdAtMs: now, expiresAtMs: now + DAY_MS, id: SESSION_TOKEN, userId: ownerKey });
  const identities = new IdentityService({
    clock: new SystemClock(),
    ids: new SystemIds(),
    oauth: {
      authorizeUrl: (input: Readonly<{ readonly state: string }>): string =>
        `/v1/auth/github/callback?code=stub&state=${input.state}`,
      exchangeCode: async (): Promise<GitHubProfile> => ({ githubId: OWNER_GITHUB_NUM, login: "ui-prop-owner" }),
    },
    ownerId: ownerKey,
    store: identityStore,
  });
  return { identities, identityStore, owner };
}

function seedInitialCards(cards: Readonly<CardService>, owner: Readonly<IdentityUser>): void {
  const viewer = { isOwner: true, user: owner };
  cards.createCard(viewer, { title: "Seed card: verify waiter board UI" });
  cards.createCard(viewer, { title: "Seed card: check column moves & chat" });
}

function createSeededBoardDeps(dbPath: string): SeededBoardDeps {
  const { identities, identityStore, owner } = createIdentityDeps(dbPath);
  const clock = new SystemClock();
  const ids = new SystemIds();
  const cardStore = new SqliteCardStore(dbPath);
  const cards = new CardService({ clock, ids, store: cardStore });
  const chatStore = new SqliteChatStore(dbPath);
  const chat = new ChatService({ cards: cardStore, clock, ids, store: chatStore });
  seedInitialCards(cards, owner);
  return {
    cards,
    chat,
    closeStores: (): void => {
      chatStore.close();
      cardStore.close();
      identityStore.close();
    },
    identities,
    sessionToken: SESSION_TOKEN,
  };
}

export { createSeededBoardDeps };
