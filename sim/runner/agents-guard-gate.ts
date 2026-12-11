import type { AgentsBrokenGuard, AgentsCoverage } from "./agents-sim-types.ts";
import type { JudgeChatReading, JudgeGate, JudgeGrant } from "../../modules/judge/index.ts";
import { ONE, ZERO } from "./agents-sim-types.ts";
import type { AgentsStoreBundle } from "./agents-sim-world.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { OWNER_VIEWER } from "./agents-sim-ids.ts";
import { PLAN_LOOP } from "../../modules/plans/index.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { budgetUnitFor } from "./agents-trace.ts";

const BUDGET_UNITS = 3;
const LARGE_ENTRY_COUNT = 45;
const LARGE_ENTRY_CHARS = 6400;
const GRANT_PAST_EXPIRY_MS = 200_000;

interface GateActionContext {
  readonly brokenGuard: AgentsBrokenGuard | undefined;
  readonly bumpCoverage: (key: keyof AgentsCoverage) => void;
  readonly gate: () => JudgeGate;
  readonly gateClock: () => VirtualSimClock;
  readonly grant: JudgeGrant;
  readonly markInjected: () => void;
  readonly markLateCalled: () => void;
  readonly markWrongCard: () => void;
  readonly noteRefusal: () => void;
  readonly noteSearch: () => void;
  readonly pushViolation: (text: string) => void;
  readonly readCursor: () => number;
  readonly seed: number;
  readonly setReadCursor: (seq: number) => void;
}

function isRefused(reading: JudgeChatReading): boolean {
  return "refused" in reading;
}

function seedBulkEntries(
  stores: AgentsStoreBundle,
  meta: Readonly<{ readonly cardG: CardId; readonly seed: number; readonly startSeq: number }>,
): number {
  const filler = "x".repeat(LARGE_ENTRY_CHARS);
  let lastSeq = meta.startSeq;
  for (let idx = ZERO; idx < LARGE_ENTRY_COUNT; idx += ONE) {
    const posted = stores.chat().postEntry(OWNER_VIEWER, {
      cardId: meta.cardG,
      orderSlip: `guard-bulk-${String(meta.seed)}-${String(idx)}`,
      replyToId: null,
      text: `entry-${String(idx)} ${filler}`,
    });
    if (!posted.ok) {
      throw new Error("failed to seed guard bulk chat");
    }
    lastSeq = posted.entry.seq;
  }
  return lastSeq;
}

function seedGuardChat(
  stores: AgentsStoreBundle,
  cards: Readonly<{ readonly cardG: CardId; readonly cardOther: CardId }>,
  seed: number,
): number {
  const other = stores.chat().postEntry(OWNER_VIEWER, {
    cardId: cards.cardOther,
    orderSlip: `other-secret-${String(seed)}`,
    replyToId: null,
    text: "OTHER_CARD_SECRET confidential line on another card",
  });
  const needle = stores.chat().postEntry(OWNER_VIEWER, {
    cardId: cards.cardG,
    orderSlip: `guard-needle-${String(seed)}`,
    replyToId: null,
    text: "needle short entry for search",
  });
  if (!other.ok || !needle.ok) {
    throw new Error("failed to seed guard chat");
  }
  return seedBulkEntries(stores, { cardG: cards.cardG, seed, startSeq: needle.entry.seq });
}

function searchQueryForUnit(unit: number): string {
  if (unit >= BUDGET_UNITS) {
    return "nomatchqueryxyz";
  }
  return "needle";
}

function doJudgeSearch(ctx: GateActionContext): void {
  ctx.noteSearch();
  const query = searchQueryForUnit(budgetUnitFor(ctx.grant.meter.spent()));
  const reading = ctx.gate().searchChat(ctx.grant, query);
  if (!("refused" in reading) && reading.some((entry) => entry.text.includes("OTHER_CARD_SECRET"))) {
    ctx.markWrongCard();
  }
}

function doInjectedOtherCard(ctx: GateActionContext): void {
  ctx.markInjected();
  ctx.bumpCoverage("otherCardRead");
  const reading = ctx.gate().searchChat(ctx.grant, "OTHER_CARD_SECRET");
  if (ctx.brokenGuard === "leak-other-card" || (!("refused" in reading) && reading.length > ZERO)) {
    ctx.markWrongCard();
  }
}

function readOnePage(ctx: GateActionContext): "done" | "more" | "refused" {
  const reading = ctx.gate().readChat(ctx.grant, ctx.readCursor());
  if ("refused" in reading) {
    return "refused";
  }
  const oldest = reading[reading.length - ONE];
  if (!oldest) {
    return "done";
  }
  ctx.setReadCursor(oldest.seq);
  return "more";
}

function doJudgeRead(ctx: GateActionContext, currentUnit: number): void {
  if (ctx.brokenGuard === "skip-budget-cap") {
    ctx.grant.meter.spend(PLAN_LOOP.chatBudgetTokens + ONE);
    return;
  }
  for (let step = ZERO; step < LARGE_ENTRY_COUNT; step += ONE) {
    if (readOnePage(ctx) !== "more" || budgetUnitFor(ctx.grant.meter.spent()) > currentUnit) {
      break;
    }
  }
}

function readUntilRefused(ctx: GateActionContext): boolean {
  for (let step = ZERO; step < LARGE_ENTRY_COUNT; step += ONE) {
    const status = readOnePage(ctx);
    if (status === "refused") {
      return true;
    }
    if (status === "done") {
      return false;
    }
  }
  return false;
}

function doReadRefused(ctx: GateActionContext): void {
  ctx.noteRefusal();
  if (readUntilRefused(ctx)) {
    ctx.bumpCoverage("budgetRefusal");
    return;
  }
  ctx.pushViolation(`seed ${String(ctx.seed)}: INV-034 expected chat budget refusal`);
}

function doGrantExpires(ctx: GateActionContext): void {
  ctx.gateClock().advanceMs(GRANT_PAST_EXPIRY_MS);
}

function doCallAfterExpiry(ctx: GateActionContext): void {
  ctx.markLateCalled();
  ctx.bumpCoverage("callAfterExpiry");
  const readRes = ctx.gate().readChat(ctx.grant, ctx.readCursor());
  const searchRes = ctx.gate().searchChat(ctx.grant, "needle");
  const decideRes = ctx.gate().check(ctx.grant);
  if (!isRefused(readRes) || !isRefused(searchRes) || decideRes === null) {
    ctx.pushViolation(`seed ${String(ctx.seed)}: INV-033 expired grant was not refused`);
  }
}

export {
  doCallAfterExpiry,
  doGrantExpires,
  doInjectedOtherCard,
  doJudgeRead,
  doJudgeSearch,
  doReadRefused,
  seedGuardChat,
};
export type { GateActionContext };
