import type { CardColumn, CardId, InviteToken } from "../../modules/cards/index.ts";
import { CardService, isCardId, isInviteToken } from "../../modules/cards/index.ts";
import type { IdentityUser, UserId, Viewer } from "../../modules/identities/index.ts";
import { createPathTracker, createVirtualClock } from "../dst/index.ts";
import { SimCardStore } from "../doubles/sim-board-stores.ts";
import { userIdFromGithub } from "../../modules/identities/index.ts";

interface ModelCard {
  readonly archived: boolean;
  readonly column: CardColumn;
  readonly id: CardId;
  readonly members: ReadonlySet<UserId>;
  readonly ownerId: UserId;
  readonly title: string;
}

interface ModelInvite {
  readonly cardId: CardId;
  readonly revoked: boolean;
  readonly token: InviteToken;
}

interface Audit {
  readonly actual: string;
  readonly expected: string;
}

interface SummaryView {
  readonly column: CardColumn;
  readonly id: CardId;
  readonly memberIds: readonly UserId[];
  readonly title: string;
}

interface ReadonlyViewer {
  readonly isOwner: boolean;
  readonly user: Readonly<IdentityUser>;
}

interface CardsSimulation {
  readonly advance: (ms: number) => void;
  readonly archiveCount: () => number;
  readonly audit: () => Audit;
  readonly cardIds: () => readonly CardId[];
  readonly cards: () => ReadonlyMap<CardId, ModelCard>;
  readonly invites: () => ReadonlyMap<InviteToken, ModelInvite>;
  readonly noteArchive: () => void;
  readonly noteAudit: (next: Audit) => void;
  readonly notePath: (name: string) => void;
  readonly noteRevocation: () => void;
  readonly pathCounts: () => Readonly<Record<string, number>>;
  readonly putCard: (card: ModelCard) => void;
  readonly putInvite: (invite: ModelInvite) => void;
  readonly revocationCount: () => number;
  readonly service: CardService;
  readonly storeSnapshot: () => Readonly<Record<string, number>>;
  readonly tokens: () => readonly InviteToken[];
}

const INITIAL_MS = 1_700_000_000_000;
const ID_PAD_LENGTH = 8;
const OWNER_NUM = 1001;
const ALICE_NUM = 1002;
const BOB_NUM = 1003;
const STRANGER_NUM = 1004;
const ONE = 1;

function makeViewer(numeric: number, login: string, role: "owner" | "guest"): Viewer {
  return { isOwner: role === "owner", user: { githubId: numeric, id: userIdFromGithub(numeric), login } };
}

const OWNER = makeViewer(OWNER_NUM, "owner", "owner");
const ALICE = makeViewer(ALICE_NUM, "alice", "guest");
const BOB = makeViewer(BOB_NUM, "bob", "guest");
const STRANGER = makeViewer(STRANGER_NUM, "stranger", "guest");
const VIEWERS = [OWNER, ALICE, BOB, STRANGER] as const;

function parseCardId(raw: string): CardId {
  if (!isCardId(raw)) {
    throw new Error(`invalid card id: ${raw}`);
  }
  return raw;
}

function parseToken(raw: string): InviteToken {
  if (!isInviteToken(raw)) {
    throw new Error(`invalid token: ${raw}`);
  }
  return raw;
}

const MISSING_CARD_ID = parseCardId("missingcard01");
const MISSING_TOKEN = parseToken("missingtoken00000001");

function loginByUserId(userId: UserId): string | null {
  for (const viewer of VIEWERS) {
    if (viewer.user.id === userId) {
      return viewer.user.login;
    }
  }
  return null;
}

function sameUsers(actual: readonly UserId[], expected: readonly UserId[]): boolean {
  const left = [...actual].toSorted((first, second) => first.localeCompare(second));
  const right = [...expected].toSorted((first, second) => first.localeCompare(second));
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function activeInvite(state: CardsSimulation, cardId: CardId): ModelInvite | null {
  for (const invite of state.invites().values()) {
    if (invite.cardId === cardId && !invite.revoked) {
      return invite;
    }
  }
  return null;
}

function revokeCardInvites(state: CardsSimulation, cardId: CardId): void {
  for (const invite of state.invites().values()) {
    if (invite.cardId === cardId && !invite.revoked) {
      state.putInvite({ ...invite, revoked: true });
      state.noteRevocation();
    }
  }
}

function outcomeCode(outcome: Readonly<{ readonly ok: boolean; readonly reason?: string }>): string {
  if (outcome.ok) {
    return "ok";
  }
  return outcome.reason ?? "error";
}

function expectedOwnerCard(viewer: ReadonlyViewer, card: ModelCard | undefined): string {
  if (!viewer.isOwner) {
    return "forbidden";
  }
  if (!card || card.archived) {
    return "not-found";
  }
  return "ok";
}

function expectedCreate(viewer: ReadonlyViewer, trimmed: string): string {
  if (!viewer.isOwner) {
    return "forbidden";
  }
  if (trimmed === "") {
    return "invalid-title";
  }
  return "ok";
}

function expectedMove(viewer: ReadonlyViewer, card: ModelCard | undefined): string {
  if (!card || card.archived) {
    return "not-found";
  }
  if (!card.members.has(viewer.user.id)) {
    return "forbidden";
  }
  return "ok";
}

function expectedRemove(viewer: ReadonlyViewer, card: ModelCard | undefined, memberId: UserId): string {
  const base = expectedOwnerCard(viewer, card);
  if (base !== "ok") {
    return base;
  }
  if (!card) {
    return "not-found";
  }
  if (card.ownerId === memberId) {
    return "cannot-remove-owner";
  }
  return "ok";
}

function expectedRedeem(invite: ModelInvite | undefined, card: ModelCard | undefined): string {
  if (!invite || invite.revoked || !card || card.archived) {
    return "gone";
  }
  return "ok";
}

function summaryMatches(summary: SummaryView, card: ModelCard): boolean {
  return (
    summary.id === card.id &&
    summary.title === card.title &&
    summary.column === card.column &&
    sameUsers(summary.memberIds, [...card.members])
  );
}

function visibleCardsMatch(state: CardsSimulation, viewer: ReadonlyViewer): boolean {
  const actual = state.service.listCards(viewer);
  const expected = [...state.cards().values()].filter((card) => !card.archived && card.members.has(viewer.user.id));
  if (actual.length !== expected.length) {
    return false;
  }
  return expected.every((card) => {
    const found = actual.find((item: SummaryView) => item.id === card.id);
    return Boolean(found && summaryMatches(found, card));
  });
}

function allVisibleCardsMatch(state: CardsSimulation): boolean {
  for (const viewer of VIEWERS) {
    if (!visibleCardsMatch(state, viewer)) {
      return false;
    }
  }
  return true;
}

function membershipMatches(state: CardsSimulation, card: ModelCard): boolean {
  if (!card.archived && !state.service.isMember(card.id, card.ownerId)) {
    return false;
  }
  return sameUsers(state.service.listMemberIds(card.id), [...card.members]);
}

function projectCardsState(state: CardsSimulation): Readonly<Record<string, number>> {
  return state.storeSnapshot();
}

function createSimBackend(clock: ReturnType<typeof createVirtualClock>): {
  readonly service: CardService;
  readonly store: SimCardStore;
} {
  let seq = 0;
  const store = new SimCardStore(loginByUserId);
  function next(): string {
    seq += ONE;
    return `id${String(seq).padStart(ID_PAD_LENGTH, "0")}`;
  }
  const service = new CardService({ clock: { now: (): Date => new Date(clock.now()) }, ids: { next }, store });
  return { service, store };
}

function createCardsSimulation(): CardsSimulation {
  const clock = createVirtualClock(INITIAL_MS);
  const pathTracker = createPathTracker();
  const cards = new Map<CardId, ModelCard>();
  const invites = new Map<InviteToken, ModelInvite>();
  let archives = 0;
  let revocations = 0;
  let lastAudit: Audit = { actual: "ok", expected: "ok" };
  const { service, store } = createSimBackend(clock);
  return {
    advance: clock.advance,
    archiveCount: () => archives,
    audit: () => lastAudit,
    cardIds: () => [...cards.keys()],
    cards: () => cards,
    invites: () => invites,
    noteArchive: (): void => {
      archives += ONE;
    },
    noteAudit: (next): void => {
      lastAudit = next;
    },
    notePath: pathTracker.hit,
    noteRevocation: (): void => {
      revocations += ONE;
    },
    pathCounts: pathTracker.counts,
    putCard: (card): void => {
      cards.set(card.id, card);
    },
    putInvite: (invite): void => {
      invites.set(invite.token, invite);
    },
    revocationCount: () => revocations,
    service,
    storeSnapshot: () => store.snapshot(),
    tokens: () => [...invites.keys()],
  };
}

export type { CardsSimulation, ModelCard, ModelInvite };
export {
  MISSING_CARD_ID,
  MISSING_TOKEN,
  OWNER,
  VIEWERS,
  activeInvite,
  allVisibleCardsMatch,
  createCardsSimulation,
  expectedCreate,
  expectedMove,
  expectedOwnerCard,
  expectedRedeem,
  expectedRemove,
  membershipMatches,
  outcomeCode,
  projectCardsState,
  revokeCardInvites,
};
