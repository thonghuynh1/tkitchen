import type { ModelCard, ModelInvite } from "./cards-hegel-model.ts";
import type { UserId } from "../../modules/identities/index.ts";

const MIN_FLOOR = 1;

function floorsOf(names: readonly string[]): Readonly<Record<string, number>> {
  return Object.fromEntries(names.map((name) => [name, MIN_FLOOR]));
}

const CARD_ARMED_FLOORS = floorsOf([
  "archivesMatch",
  "cannotRemoveOwner",
  "forbiddenRefused",
  "goneInviteRefused",
  "invalidTitleRefused",
  "membershipAgrees",
  "notFoundRefused",
  "outcomesAgree",
  "revocationsMatch",
  "visibleCardsAgree",
]);

const CARD_PATH_FLOORS = floorsOf([
  "archive:ok",
  "closeSharing:ok",
  "create:forbidden",
  "create:invalid-title",
  "create:ok",
  "invite:created",
  "invite:reused",
  "move:archived-non-member:not-found",
  "move:forbidden",
  "move:ok",
  "redeem:gone",
  "redeem:ok",
  "remove:cannot-remove-owner",
  "remove:ok",
]);

const CARD_RULE_FLOORS = floorsOf([
  "advanceClock",
  "archiveCard",
  "closeSharing",
  "createCard",
  "getOrCreateInvite",
  "moveCard",
  "redeemInvite",
  "removeMember",
]);

function archivedMovePath(card: ModelCard, viewerId: UserId, actual: string): string {
  if (card.members.has(viewerId)) {
    return `move:archived-owner:${actual}`;
  }
  return `move:archived-non-member:${actual}`;
}

function movePathName(card: ModelCard | undefined, viewerId: UserId, actual: string): string {
  if (!card) {
    return `move:${actual}`;
  }
  if (card.archived) {
    return archivedMovePath(card, viewerId, actual);
  }
  return `move:${actual}`;
}

function invitePathName(actual: string, ok: boolean, existing: ModelInvite | null): string {
  if (!ok) {
    return `invite:${actual}`;
  }
  if (existing) {
    return "invite:reused";
  }
  return "invite:created";
}

export { CARD_ARMED_FLOORS, CARD_PATH_FLOORS, CARD_RULE_FLOORS, invitePathName, movePathName };
