import {
  CARD_ARMED_FLOORS,
  CARD_PATH_FLOORS,
  CARD_RULE_FLOORS,
  invitePathName,
  movePathName,
} from "./runner/cards-hegel-paths.ts";
import type { CardId, InviteToken } from "../modules/cards/index.ts";
import type { CardsSimulation, ModelCard, ModelInvite } from "./runner/cards-hegel-model.ts";
import type { DstInvariant, DstMachine, TestCase } from "./dst/index.ts";
import {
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
} from "./runner/cards-hegel-model.ts";
import { expect, it } from "vitest";
import { gs, pickDelayMs, runDstAsync } from "./dst/index.ts";
import { CARD_COLUMNS } from "../modules/cards/index.ts";
import type { UserId } from "../modules/identities/index.ts";

const MAX_DELAY_MS = 60_000;
const NONE = 0;
const VIEWER_GEN = gs.sampledFrom(VIEWERS);
const COLUMN_GEN = gs.sampledFrom(CARD_COLUMNS);
const TITLE_GEN = gs.sampledFrom(["Alpha", "Beta", "   "] as const);

function drawCardId(tc: TestCase, state: CardsSimulation): CardId {
  return tc.draw(gs.sampledFrom([...state.cardIds(), MISSING_CARD_ID]), "cardId");
}

function drawToken(tc: TestCase, state: CardsSimulation): InviteToken {
  return tc.draw(gs.sampledFrom([...state.tokens(), MISSING_TOKEN]), "token");
}

function findViewer(ownerId: UserId): (typeof VIEWERS)[number] | null {
  for (const candidate of VIEWERS) {
    if (candidate.user.id === ownerId) {
      return candidate;
    }
  }
  return null;
}

function drawActorForCard(tc: TestCase, ownerId: UserId | null, name: string): (typeof VIEWERS)[number] {
  if (ownerId && tc.draw(gs.booleans(), `${name}AsOwner`)) {
    const owner = findViewer(ownerId);
    if (owner) {
      return owner;
    }
  }
  return tc.draw(VIEWER_GEN, name);
}

function ownerIdOf(state: CardsSimulation, cardId: CardId): UserId | null {
  const card = state.cards().get(cardId);
  if (card) {
    return card.ownerId;
  }
  return null;
}

function recordRule(
  state: CardsSimulation,
  step: Readonly<{ readonly actual: string; readonly expected: string; readonly pathName: string }>,
): void {
  state.notePath(step.pathName);
  state.noteAudit({ actual: step.actual, expected: step.expected });
}

function createCardRule(tc: TestCase, state: CardsSimulation): void {
  const viewer = drawActorForCard(tc, OWNER.user.id, "creator");
  const title = tc.draw(TITLE_GEN, "title");
  const trimmed = title.trim();
  const outcome = state.service.createCard(viewer, { title });
  const actual = outcomeCode(outcome);
  recordRule(state, { actual, expected: expectedCreate(viewer, trimmed), pathName: `create:${actual}` });
  if (outcome.ok) {
    state.putCard({
      archived: false,
      column: "todo",
      id: outcome.card.id,
      members: new Set<UserId>([viewer.user.id]),
      ownerId: viewer.user.id,
      title: trimmed,
    });
  }
}

function moveCardRule(tc: TestCase, state: CardsSimulation): void {
  const cardId = drawCardId(tc, state);
  const viewer = drawActorForCard(tc, ownerIdOf(state, cardId), "mover");
  const column = tc.draw(COLUMN_GEN, "column");
  const card = state.cards().get(cardId);
  const outcome = state.service.moveCard(viewer, { cardId, column });
  const actual = outcomeCode(outcome);
  recordRule(state, {
    actual,
    expected: expectedMove(viewer, card),
    pathName: movePathName(card, viewer.user.id, actual),
  });
  if (outcome.ok && card) {
    state.putCard({ ...card, column });
  }
}

function inviteOutcomeCode(
  outcome: Readonly<{
    readonly invite?: Readonly<{ readonly token: InviteToken }>;
    readonly ok: boolean;
    readonly reason?: string;
  }>,
  existing: ModelInvite | null,
): string {
  if (outcome.ok && existing && outcome.invite && outcome.invite.token !== existing.token) {
    return "duplicate-invite";
  }
  return outcomeCode(outcome);
}

function getOrCreateInviteRule(tc: TestCase, state: CardsSimulation): void {
  const cardId = drawCardId(tc, state);
  const card = state.cards().get(cardId);
  const viewer = drawActorForCard(tc, ownerIdOf(state, cardId), "inviter");
  const existing = activeInvite(state, cardId);
  const outcome = state.service.getOrCreateInvite(viewer, { cardId });
  const actual = inviteOutcomeCode(outcome, existing);
  recordRule(state, {
    actual,
    expected: expectedOwnerCard(viewer, card),
    pathName: invitePathName(actual, outcome.ok, existing),
  });
  if (outcome.ok && !existing) {
    state.putInvite({ cardId, revoked: false, token: outcome.invite.token });
  }
}

function redeemInviteRule(tc: TestCase, state: CardsSimulation): void {
  const viewer = tc.draw(VIEWER_GEN, "redeemer");
  const token = drawToken(tc, state);
  const invite = state.invites().get(token);
  const card = invite && state.cards().get(invite.cardId);
  const outcome = state.service.redeemInvite(viewer, { token });
  const actual = outcomeCode(outcome);
  recordRule(state, { actual, expected: expectedRedeem(invite, card), pathName: `redeem:${actual}` });
  if (outcome.ok && card) {
    state.putCard({ ...card, members: new Set<UserId>([...card.members, viewer.user.id]) });
  }
}

function applyRemovedMember(state: CardsSimulation, card: ModelCard, memberId: UserId): void {
  state.putCard({ ...card, members: new Set<UserId>([...card.members].filter((id) => id !== memberId)) });
  revokeCardInvites(state, card.id);
}

function removeMemberRule(tc: TestCase, state: CardsSimulation): void {
  const cardId = drawCardId(tc, state);
  const card = state.cards().get(cardId);
  const ownerId = ownerIdOf(state, cardId);
  const viewer = drawActorForCard(tc, ownerId, "remover");
  const memberId = drawActorForCard(tc, ownerId, "member").user.id;
  const outcome = state.service.removeMember(viewer, { cardId, memberId });
  const actual = outcomeCode(outcome);
  recordRule(state, { actual, expected: expectedRemove(viewer, card, memberId), pathName: `remove:${actual}` });
  if (outcome.ok && card) {
    applyRemovedMember(state, card, memberId);
  }
}

function closeSharingRule(tc: TestCase, state: CardsSimulation): void {
  const cardId = drawCardId(tc, state);
  const card = state.cards().get(cardId);
  const viewer = drawActorForCard(tc, ownerIdOf(state, cardId), "closer");
  const outcome = state.service.closeSharing(viewer, { cardId });
  const actual = outcomeCode(outcome);
  recordRule(state, { actual, expected: expectedOwnerCard(viewer, card), pathName: `closeSharing:${actual}` });
  if (outcome.ok && card) {
    state.putCard({ ...card, members: new Set<UserId>([card.ownerId]) });
    revokeCardInvites(state, cardId);
  }
}

function archiveCardRule(tc: TestCase, state: CardsSimulation): void {
  const cardId = drawCardId(tc, state);
  const card = state.cards().get(cardId);
  const viewer = drawActorForCard(tc, ownerIdOf(state, cardId), "archiver");
  const outcome = state.service.archiveCard(viewer, { cardId });
  const actual = outcomeCode(outcome);
  recordRule(state, { actual, expected: expectedOwnerCard(viewer, card), pathName: `archive:${actual}` });
  if (outcome.ok && card) {
    state.putCard({ ...card, archived: true, members: new Set<UserId>([card.ownerId]) });
    revokeCardInvites(state, cardId);
    state.noteArchive();
  }
}

function refusalInvariant(expected: string): DstInvariant<CardsSimulation> {
  return {
    armed: (state) => state.audit().expected === expected,
    holds: (state) => state.audit().actual === expected,
    says: `refusal code must equal ${expected}`,
  };
}

const machine: DstMachine<CardsSimulation> = {
  armedFloors: CARD_ARMED_FLOORS,
  initial: createCardsSimulation,
  invariants: {
    archivesMatch: {
      armed: (state) => state.archiveCount() > NONE,
      holds: (state) => state.audit().actual === state.audit().expected,
      says: "card archive must align with the model",
    },
    cannotRemoveOwner: refusalInvariant("cannot-remove-owner"),
    forbiddenRefused: refusalInvariant("forbidden"),
    goneInviteRefused: refusalInvariant("gone"),
    invalidTitleRefused: refusalInvariant("invalid-title"),
    membershipAgrees: {
      armed: (state) => state.cards().size > NONE,
      holds: (state) => [...state.cards().values()].every((card) => membershipMatches(state, card)),
      says: "card membership and owner presence must align with the model",
    },
    notFoundRefused: refusalInvariant("not-found"),
    outcomesAgree: {
      armed: () => true,
      holds: (state) => state.audit().actual === state.audit().expected,
      says: "every CardService outcome must match the independent model",
    },
    revocationsMatch: {
      armed: (state) => state.revocationCount() > NONE,
      holds: (state) => state.audit().actual === state.audit().expected,
      says: "invite revocation must align with the model",
    },
    visibleCardsAgree: {
      armed: () => true,
      holds: allVisibleCardsMatch,
      says: "visible active cards per viewer must match the model",
    },
  },
  name: "cards-service-stateful-dst",
  pathFloors: CARD_PATH_FLOORS,
  paths: (state) => state.pathCounts(),
  projectState: projectCardsState,
  ruleFloors: CARD_RULE_FLOORS,
  rules: {
    advanceClock: (tc, state) => {
      state.advance(pickDelayMs(tc, MAX_DELAY_MS));
    },
    archiveCard: archiveCardRule,
    closeSharing: closeSharingRule,
    createCard: createCardRule,
    getOrCreateInvite: getOrCreateInviteRule,
    moveCard: moveCardRule,
    redeemInvite: redeemInviteRule,
    removeMember: removeMemberRule,
  },
};

it(
  "holds CardService lifecycle, invite revocation, and membership invariants under Hegel DST",
  { timeout: 60_000 },
  async () => {
    expect.hasAssertions();

    await expect(runDstAsync(machine)).resolves.toBeUndefined();
  },
);
