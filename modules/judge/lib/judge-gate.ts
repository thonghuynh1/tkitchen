import type {
  JudgeCards,
  JudgeChat,
  JudgeChatReading,
  JudgeChatRefusal,
  JudgeChatTools,
  JudgeGrant,
  JudgeMeter,
} from "./contract.ts";
import type { Clock } from "../../platform/index.ts";
import type { EntryView } from "./chat-window.ts";
import { PLAN_LOOP } from "../../plans/index.ts";
import type { PlanId } from "../../plans/index.ts";
import { collectPage } from "./chat-page.ts";

const FETCH_LIMIT = 200;
const NONE = 0;
const BUDGET_USED_UP = "chat budget used up; decide with what you have";

interface JudgeGateDeps {
  readonly cards: Pick<JudgeCards, "isLive">;
  readonly chat: Pick<JudgeChat, "readBefore" | "search">;
  readonly clock: Pick<Clock, "now">;
  readonly currentPlanId?: (cardKey: string) => PlanId | null;
  readonly sessionLive: (sessionKey: string) => boolean;
}

interface GrantRequest {
  readonly cardKey: string;
  readonly expiresAt: string;
  readonly planId: PlanId | null;
  readonly sessionKey: string;
  readonly spentTokens: number;
}

function mintMeter(startTokens: number): JudgeMeter {
  let spent = startTokens;
  return {
    spend: (tokens: number): void => {
      spent += tokens;
    },
    spent: (): number => spent,
  };
}

function mintGrant(request: Readonly<GrantRequest>): JudgeGrant {
  return {
    budgetTokens: PLAN_LOOP.chatBudgetTokens,
    cardKey: request.cardKey,
    expiresAt: request.expiresAt,
    meter: mintMeter(request.spentTokens),
    planId: request.planId,
    sessionKey: request.sessionKey,
  };
}

function refusal(reason: string): JudgeChatRefusal {
  return { refused: reason };
}

function spendPage(grant: Readonly<JudgeGrant>, fetched: readonly EntryView[], limit: number): JudgeChatReading {
  const collected = collectPage(fetched, limit);
  if (fetched.length > NONE && collected.page.length === NONE) {
    return refusal(BUDGET_USED_UP);
  }
  grant.meter.spend(collected.tokens);
  return collected.page;
}

class JudgeGate {
  private readonly deps: JudgeGateDeps;

  public constructor(deps: JudgeGateDeps) {
    this.deps = deps;
  }

  public check(grant: Readonly<JudgeGrant>): JudgeChatRefusal | null {
    if (this.deps.clock.now().toISOString() > grant.expiresAt) {
      return refusal("the judge grant has expired");
    }
    if (!this.deps.sessionLive(grant.sessionKey)) {
      return refusal("the judge session is over");
    }
    if (!this.deps.cards.isLive(grant.cardKey)) {
      return refusal("the card is not available");
    }
    if (this.planChanged(grant)) {
      return refusal("the card's plan changed during this judge session");
    }
    return null;
  }

  private planChanged(grant: Readonly<JudgeGrant>): boolean {
    return typeof this.deps.currentPlanId === "function" && this.deps.currentPlanId(grant.cardKey) !== grant.planId;
  }

  public readChat(grant: Readonly<JudgeGrant>, beforeSeq: number): JudgeChatReading {
    if (!Number.isInteger(beforeSeq)) {
      return refusal("beforeSeq must be a whole number");
    }
    return this.page(grant, () => this.deps.chat.readBefore(grant.cardKey, beforeSeq, FETCH_LIMIT));
  }

  public searchChat(grant: Readonly<JudgeGrant>, query: string): JudgeChatReading {
    const trimmed = query.trim();
    if (trimmed === "") {
      return refusal("chat_search needs a non-empty query");
    }
    return this.page(grant, () => this.deps.chat.search(grant.cardKey, trimmed, FETCH_LIMIT));
  }

  public toolsFor(grant: Readonly<JudgeGrant>): JudgeChatTools {
    return {
      checkDecide: (): JudgeChatRefusal | null => this.check(grant),
      readChat: (beforeSeq: number): JudgeChatReading => this.readChat(grant, beforeSeq),
      searchChat: (query: string): JudgeChatReading => this.searchChat(grant, query),
    };
  }

  private page(grant: Readonly<JudgeGrant>, fetchNewestFirst: () => readonly EntryView[]): JudgeChatReading {
    const refused = this.check(grant);
    if (refused !== null) {
      return refused;
    }
    const left = grant.budgetTokens - grant.meter.spent();
    if (left <= NONE) {
      return refusal(BUDGET_USED_UP);
    }
    return spendPage(grant, fetchNewestFirst(), Math.min(PLAN_LOOP.chatPageTokens, left));
  }
}

export { JudgeGate, mintGrant };
