import {
  BackgroundScheduler,
  PATH_DELIMITER,
  SystemClock,
  SystemIds,
  kitchenHome,
} from "../../../platform/adapters.ts";
import type { CardId, CardService } from "../../../cards/index.ts";
import type { ChatEntry, ChatEntryId, ChatService } from "../../../chat/index.ts";
import type {
  JudgeCaps,
  JudgeChatEntry,
  JudgeOwner,
  JudgePlans,
  JudgeRunner,
  JudgeStore,
} from "../../../judge/index.ts";
import { JudgeRouter, NotReadyJudgeRunner } from "../../../judge/index.ts";
import { PiJudgeRunner, loadJudgeGuide } from "../../../judge/adapters.ts";
import type { InMemoryLiveHub } from "../../../live/index.ts";
import type { PlanStore } from "../../../plans/index.ts";
import type { SqliteCardStore } from "../../../cards/adapters.ts";
import type { SqliteChatStore } from "../../../chat/adapters.ts";
import { isCardId } from "../../../cards/index.ts";
import { isChatEntryId } from "../../../chat/index.ts";
import { waiterPingId } from "../../../waiter/index.ts";

const EMPTY_PAUSES = 0;
const DEFAULT_MAX_PARALLEL = 1;
const DEFAULT_MAX_PER_HOUR = 10;
const DEFAULT_TIMEOUT_S = 180;
const MS_PER_SECOND = 1000;

function parseJudgeCaps(env: NodeJS.ProcessEnv, log?: (message: string) => void): JudgeCaps {
  const positiveInt = (name: string, fallback: number): number => {
    const raw = env[name];
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (/^\d+$/.test(raw) && Number.isSafeInteger(value) && value > 0) return value;
    log?.(`${name} is not a positive integer; using ${fallback}`);
    return fallback;
  };
  return {
    maxParallel: positiveInt("TKITCHEN_JUDGE_MAX_PARALLEL", DEFAULT_MAX_PARALLEL),
    maxPerHour: positiveInt("TKITCHEN_JUDGE_MAX_PER_HOUR", DEFAULT_MAX_PER_HOUR),
    timeoutMs: positiveInt("TKITCHEN_JUDGE_TIMEOUT_S", DEFAULT_TIMEOUT_S) * MS_PER_SECOND,
  };
}

function judgeRunnerFromEnv(env: NodeJS.ProcessEnv): JudgeRunner {
  const modelId = env["TKITCHEN_JUDGE_MODEL"];
  if (modelId === undefined || modelId === "") {
    return new NotReadyJudgeRunner("TKITCHEN_JUDGE_MODEL is not set");
  }
  return new PiJudgeRunner({
    env,
    extensionPaths: (env["TKITCHEN_JUDGE_EXTENSIONS"] ?? "")
      .split(PATH_DELIMITER)
      .map((part) => part.trim())
      .filter((part) => part !== ""),
    kitchenHome: kitchenHome(env),
    modelId,
  });
}

interface BoardJudgeDeps {
  store: JudgeStore;
  chat: ChatService;
  chatStore: SqliteChatStore;
  cardStore: SqliteCardStore;
  cards: CardService;
  live?: InMemoryLiveHub | undefined;
  publishChatEntry?: ((entry: ChatEntry) => void) | undefined;
  ownerId?: JudgeOwner["id"];
  ownerLogin: () => string | null;
  runner: JudgeRunner;
  caps: JudgeCaps;
  plans?: JudgePlans;
  guide?: string;
  log?: (message: string) => void;
}

function buildJudgePlans(
  planStore: PlanStore,
  onWorkQueued: () => void,
  onReplayed?: (card: CardId) => void,
): JudgePlans {
  const replayed: { onReplayed?: (card: string) => void } = {};
  if (onReplayed) {
    replayed.onReplayed = (card: string): void => {
      if (isCardId(card)) {
        onReplayed(card);
      }
    };
  }
  return {
    ...replayed,
    act: (input) => planStore.act(input),
    enqueueWork: (input) => planStore.enqueueWork(input),
    hasActivePause: (cardKey) => {
      if (!isCardId(cardKey)) {
        return false;
      }
      return planStore.listActivePauses(cardKey).length > EMPTY_PAUSES;
    },
    lastFinishedPlannerSession: (planId) => planStore.lastFinishedPlannerSession(planId),
    liftPauses: (cardKey, at, liftKey) => {
      if (!isCardId(cardKey)) {
        return false;
      }
      return planStore.liftPauses(cardKey, at, liftKey);
    },
    loadState: (planId) => planStore.loadState(planId),
    loadStateForCard: (cardKey) => {
      if (!isCardId(cardKey)) {
        return null;
      }
      const open = planStore.openPlanFor(cardKey);
      if (open === null) {
        return null;
      }
      return planStore.loadState(open.id);
    },
    onWorkQueued,
    open: (input) => planStore.open(input),
    runnerProgram: "pi",
  };
}

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("judge card id is malformed");
  return raw;
}

function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("judge chat entry id is malformed");
  return raw;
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

function toJudgeLines(entries: readonly StoredLine[]): JudgeChatEntry[] {
  return entries.map((entry: StoredLine) => ({
    entryId: entry.id,
    seq: entry.seq,
    authorId: entry.authorId,
    authorLogin: entry.authorLogin,
    at: entry.createdAt,
    replyToId: entry.replyToId,
    text: entry.text,
  }));
}

function buildBoardJudge(deps: BoardJudgeDeps): JudgeRouter {
  const extra: { plans?: JudgePlans; log?: (message: string) => void } = {};
  if (deps.plans) {
    extra.plans = deps.plans;
  }
  if (deps.log) {
    extra.log = deps.log;
  }
  return new JudgeRouter({
    store: deps.store,
    pingIdFor: (card, entry) => waiterPingId(requireCardId(card), entry),
    runner: deps.runner,
    caps: deps.caps,
    guide: deps.guide ?? loadJudgeGuide(),
    ...extra,
    clock: new SystemClock(),
    scheduler: new BackgroundScheduler(),
    ids: new SystemIds(),
    owner: { id: deps.ownerId ?? null, login: deps.ownerLogin },
    replies: {
      post: (input) => {
        const outcome = deps.chat.postWaiterEntry({
          id: requireEntryId(input.id),
          cardId: requireCardId(input.cardId),
          replyToId: input.replyToId === null ? null : requireEntryId(input.replyToId),
          text: input.text,
        });
        if (outcome.ok) {
          if (outcome.inserted) deps.publishChatEntry?.(outcome.entry);
          return "posted";
        }
        if (outcome.reason === "invalid-reply-target") throw new Error("invalid waiter reply target");
        return "archived";
      },
    },
    labels: {
      setAnswer: (cardKey, entryKey, answer, reason) => {
        const cardId = requireCardId(cardKey);
        const entryId = requireEntryId(entryKey);
        deps.chatStore.setAnswer(entryId, answer, reason);
        if (deps.live === undefined) return;
        const label = deps.chatStore.waiterLabel(entryId);
        if (label !== null)
          deps.live.broadcast(deps.cards.listMemberIds(cardId), "waiter_status", { cardId, entryId, ...label });
      },
    },
    cards: {
      isLive: (cardKey) => isCardId(cardKey) && deps.cardStore.getCard(cardKey)?.archivedAt === null,
    },
    chat: {
      lines: (cardKey) => toJudgeLines(deps.chatStore.listEntriesAfter(requireCardId(cardKey), 0)),
      readBefore: (cardKey, beforeSeq, limit) =>
        toJudgeLines(deps.chatStore.readEntriesBefore(requireCardId(cardKey), beforeSeq, limit)),
      search: (cardKey, query, limit) =>
        toJudgeLines(deps.chatStore.searchEntries(requireCardId(cardKey), query, limit)),
    },
  });
}

export { buildBoardJudge, buildJudgePlans, judgeRunnerFromEnv, parseJudgeCaps };
