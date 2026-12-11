import type {
  JudgeChatEntry,
  JudgeInput,
  JudgeMove,
  JudgeOutcome,
  JudgePlans,
  JudgeReplies,
  JudgeRunner,
  JudgeStore,
} from "../../modules/judge/index.ts";
import { JudgeGate, JudgeRouter } from "../../modules/judge/index.ts";
import { OWNER_ID, OWNER_VIEWER, asCardId, asEntryId } from "./agents-sim-ids.ts";
import { waiterPing, waiterPingId } from "../../modules/waiter/index.ts";
import type { AgentsStoreBundle } from "./agents-sim-world.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { ChatEntry } from "../../modules/chat/index.ts";
import type { KitchenStore } from "../../modules/triggers/adapters.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import type { ProgramKind } from "./agents-trace.ts";
import type { Scheduler } from "../../modules/platform/index.ts";
import type { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { isCardId } from "../../modules/cards/index.ts";

const ZERO = 0;
const ONE = 1;
const JUDGE_TIMEOUT_MS = 180_000;
const JUDGE_MAX_PER_HOUR = 100;
const JUDGE_CTX_WINDOW = 200_000;
const JUDGE_TOKENS = 500;
const FLUSH_TURNS = 200;

interface ScriptedDecision {
  readonly moves: readonly JudgeMove[];
  readonly summary: string | null;
}

interface StoredLine {
  readonly authorId: ChatEntry["authorId"];
  readonly authorLogin: string;
  readonly createdAt: string;
  readonly id: ChatEntry["id"];
  readonly replyToId: ChatEntry["replyToId"];
  readonly seq: number;
  readonly text: string;
}

function decisionSummary(decision: ScriptedDecision, mustSummarize: boolean): string | null {
  if (decision.summary !== null) {
    return decision.summary;
  }
  if (mustSummarize) {
    return "sim summary";
  }
  return null;
}

class ScriptedJudgeRunner implements JudgeRunner {
  private nextDecision: ScriptedDecision | null = null;
  private readonly contextWindow = JUDGE_CTX_WINDOW;

  public arm(decision: Readonly<{ readonly moves: readonly JudgeMove[]; readonly summary?: string | null }>): void {
    this.nextDecision = { moves: decision.moves, summary: decision.summary ?? null };
  }

  public async check(): Promise<{ ready: true; model: string; contextWindow: number }> {
    return { contextWindow: this.contextWindow, model: "sim-judge", ready: true };
  }

  public async run(input: Readonly<Pick<JudgeInput, "mustSummarize">>): Promise<JudgeOutcome> {
    const decision = this.nextDecision;
    this.nextDecision = null;
    if (decision === null) {
      return { detail: "no scripted decision armed", ok: false, reason: "no-decide", sessionFile: null };
    }
    return {
      moves: decision.moves,
      ok: true,
      sessionFile: null,
      summary: decisionSummary(decision, input.mustSummarize),
      tokens: JUDGE_TOKENS,
    };
  }
}

function toJudgeLines(entries: readonly StoredLine[]): JudgeChatEntry[] {
  return entries.map((entry: StoredLine) => ({
    at: entry.createdAt,
    authorId: entry.authorId,
    authorLogin: entry.authorLogin,
    entryId: entry.id,
    replyToId: entry.replyToId,
    seq: entry.seq,
    text: entry.text,
  }));
}

function armCrashAfterCommit(getKitchen: () => KitchenStore, shouldCrash: () => boolean): JudgeStore {
  const kitchen = getKitchen();
  const original = kitchen.applyJudgment.bind(kitchen);
  return new Proxy(kitchen, {
    get: (obj: Readonly<KitchenStore>, prop, receiver): unknown => {
      if (prop === "applyJudgment") {
        return (...args: readonly unknown[]): unknown => {
          const outcome: unknown = Reflect.apply(original, obj, args);
          if (outcome === "applied" && shouldCrash()) {
            throw new ProcessCrash("injected crash after decide commit");
          }
          return outcome;
        };
      }
      const value: unknown = Reflect.get(obj, prop, receiver);
      if (typeof value === "function") {
        return value.bind(obj);
      }
      return value;
    },
  });
}

function buildJudgePlansForSim(getPlans: () => SqlitePlanStore, getProgram: () => ProgramKind): JudgePlans {
  return {
    act: (input) => getPlans().act(input),
    enqueueWork: (input) => getPlans().enqueueWork(input),
    hasActivePause: (cardKey) => isCardId(cardKey) && getPlans().listActivePauses(cardKey).length > ZERO,
    lastFinishedPlannerSession: (planId) => getPlans().lastFinishedPlannerSession(planId),
    liftPauses: (cardKey, at, liftKey) => isCardId(cardKey) && getPlans().liftPauses(cardKey, at, liftKey),
    loadState: (planId) => getPlans().loadState(planId),
    loadStateForCard: (cardKey) => {
      if (!isCardId(cardKey)) {
        return null;
      }
      const open = getPlans().openPlanFor(cardKey);
      if (open === null) {
        return null;
      }
      return getPlans().loadState(open.id);
    },
    onWorkQueued: () => {
      Object.freeze({});
    },
    open: (input) => getPlans().open(input),
    get runnerProgram(): string {
      return getProgram();
    },
  };
}

function isLiveCard(stores: AgentsStoreBundle, cardKey: string): boolean {
  if (!isCardId(cardKey)) {
    return false;
  }
  const card = stores.cardStore().getCard(cardKey);
  if (card === null) {
    return false;
  }
  return card.archivedAt === null;
}

function parseReplyTo(raw: string | null): ReturnType<typeof asEntryId> | null {
  if (raw === null) {
    return null;
  }
  return asEntryId(raw);
}

interface BuildJudgeRouterInput {
  readonly clock: () => VirtualSimClock;
  readonly getProgram: () => ProgramKind;
  readonly nextId: (prefix: string) => string;
  readonly runner: () => ScriptedJudgeRunner;
  readonly scheduler: () => Scheduler;
  readonly shouldCrashAfterCommit: () => boolean;
  readonly stores: AgentsStoreBundle;
}

function buildSimJudgeRouter(input: BuildJudgeRouterInput): JudgeRouter {
  const { clock, getProgram, nextId, runner, scheduler, shouldCrashAfterCommit, stores } = input;
  return new JudgeRouter({
    caps: { maxParallel: ONE, maxPerHour: JUDGE_MAX_PER_HOUR, timeoutMs: JUDGE_TIMEOUT_MS },
    cards: { isLive: (cardKey): boolean => isLiveCard(stores, cardKey) },
    chat: {
      lines: (cardKey): JudgeChatEntry[] => toJudgeLines(stores.chatStore().listEntriesAfter(asCardId(cardKey), ZERO)),
      readBefore: (cardKey, beforeSeq, limit): JudgeChatEntry[] =>
        toJudgeLines(stores.chatStore().readEntriesBefore(asCardId(cardKey), beforeSeq, limit)),
      search: (cardKey, query, limit): JudgeChatEntry[] =>
        toJudgeLines(stores.chatStore().searchEntries(asCardId(cardKey), query, limit)),
    },
    clock: { now: (): Date => clock().now() },
    guide: "sim judge guide",
    ids: { next: (): string => nextId("js") },
    labels: {
      setAnswer: (
        ...args: readonly [string, string, "not_answered" | "replied" | "thinking" | null, string | null]
      ): void => {
        const [, entryKey, answer, reason] = args;
        stores.chatStore().setAnswer(asEntryId(entryKey), answer, reason);
      },
    },
    owner: { id: OWNER_ID, login: (): string => "owner" },
    pingIdFor: (card, entry): string => waiterPingId(asCardId(card), entry),
    plans: buildJudgePlansForSim(stores.plans, getProgram),
    replies: {
      post: (reply: Readonly<Parameters<JudgeReplies["post"]>[typeof ZERO]>): "archived" | "posted" => {
        const outcome = stores.chat().postWaiterEntry({
          cardId: asCardId(reply.cardId),
          id: asEntryId(reply.id),
          replyToId: parseReplyTo(reply.replyToId),
          text: reply.text,
        });
        if (outcome.ok) {
          return "posted";
        }
        return "archived";
      },
    },
    runner: runner(),
    scheduler: scheduler(),
    store: armCrashAfterCommit(stores.kitchen, shouldCrashAfterCommit),
  });
}

function buildSimGate(stores: AgentsStoreBundle, clock: () => VirtualSimClock): JudgeGate {
  return new JudgeGate({
    cards: { isLive: (cardKey): boolean => isLiveCard(stores, cardKey) },
    chat: {
      readBefore: (cardKey, beforeSeq, limit): JudgeChatEntry[] =>
        toJudgeLines(stores.chatStore().readEntriesBefore(asCardId(cardKey), beforeSeq, limit)),
      search: (cardKey, query, limit): JudgeChatEntry[] =>
        toJudgeLines(stores.chatStore().searchEntries(asCardId(cardKey), query, limit)),
    },
    clock: { now: (): Date => clock().now() },
    sessionLive: (): boolean => true,
  });
}

interface SettleProbe {
  readonly expectUnpostedOnly: boolean;
  readonly judgeRouter: () => JudgeRouter;
  readonly stores: AgentsStoreBundle;
}

function isSettled(probe: SettleProbe): boolean {
  const kitchen = probe.stores.kitchen();
  const unposted = kitchen.unpostedSessions().length > ZERO;
  if (probe.expectUnpostedOnly) {
    return unposted;
  }
  const hasEligible = kitchen.eligiblePings().length > ZERO || kitchen.eligibleDispatcherTriggers().length > ZERO;
  return probe.judgeRouter().sessionSlots().length === ZERO && !unposted && !hasEligible;
}

async function waitTurn(turn: number, probe: SettleProbe): Promise<void> {
  if (turn >= FLUSH_TURNS) {
    return;
  }
  await Promise.resolve();
  if (isSettled(probe)) {
    return;
  }
  await waitTurn(turn + ONE, probe);
}

async function waitForJudgeSettled(probe: SettleProbe): Promise<void> {
  await waitTurn(ZERO, probe);
}

interface OwnerPingInput {
  readonly cardId: CardId;
  readonly slip: string;
  readonly stores: AgentsStoreBundle;
  readonly text: string;
}

function postOwnerPing(input: OwnerPingInput): ChatEntry {
  const { cardId, slip, stores, text } = input;
  const posted = stores.chat().postEntry(OWNER_VIEWER, { cardId, orderSlip: slip, replyToId: null, text });
  if (!posted.ok) {
    throw new Error(`failed to post owner ping: ${posted.reason}`);
  }
  const ping = waiterPing(
    {
      attempts: ZERO,
      authorId: OWNER_ID,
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
  return posted.entry;
}

export { ScriptedJudgeRunner, buildSimGate, buildSimJudgeRouter, postOwnerPing, waitForJudgeSettled };
export type { ScriptedDecision };
