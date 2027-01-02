import type { BehavioralControl } from "../../testing/index.ts";

const CARDS_UNIT_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/cards/tests/cards.test.ts",
];
const CARDS_SIM_CMD: readonly string[] = ["node", "scripts/dst.ts", "smoke", "sim/cards-hegel.sim.ts", "--seeds=100"];

const controls: readonly BehavioralControl[] = [
  {
    command: CARDS_SIM_CMD,
    expectFailure: ["cards-service-stateful-dst: forbiddenRefused", "cards-service-stateful-dst: archivesMatch"],
    file: "modules/cards/lib/service.ts",
    name: "cards/allow-non-owner-create",
    next: 'createCard(viewer: Viewer, input: { title: string }): CreateCardOutcome {\n    if (false && !viewer.isOwner) return { ok: false, reason: "forbidden" };',
    old: 'createCard(viewer: Viewer, input: { title: string }): CreateCardOutcome {\n    if (!viewer.isOwner) return { ok: false, reason: "forbidden" };',
  },
  {
    command: CARDS_UNIT_CMD,
    expectFailure: "enforces owner-only creation, trims titles, and hides cards from strangers",
    file: "modules/cards/lib/service.ts",
    name: "cards/skip-title-trim",
    next: "const title = input.title;",
    old: "const title = input.title.trim();",
  },
  {
    command: CARDS_SIM_CMD,
    expectFailure: ["cards-service-stateful-dst: notFoundRefused", "cards-service-stateful-dst: archivesMatch"],
    file: "modules/cards/lib/service.ts",
    name: "cards/allow-move-archived",
    next: 'moveCard(viewer: Viewer, input: { cardId: CardId; column: CardColumn }): MoveCardOutcome {\n    const card = this.store.getCard(input.cardId);\n    if (card === null) return { ok: false, reason: "not-found" };',
    old: 'moveCard(viewer: Viewer, input: { cardId: CardId; column: CardColumn }): MoveCardOutcome {\n    const card = this.store.getCard(input.cardId);\n    if (card === null || card.archivedAt !== null) return { ok: false, reason: "not-found" };',
  },
  {
    command: CARDS_UNIT_CMD,
    expectFailure: null,
    file: "modules/cards/lib/service.ts",
    name: "cards/positive-default-todo",
    next: 'column: "todo" as const,',
    old: 'column: "todo",',
  },
];

export { controls };
