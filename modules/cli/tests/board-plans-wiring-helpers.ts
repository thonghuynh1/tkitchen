import { CardService, isCardId } from "../../cards/index.ts";
import type { JudgeInput, JudgeMove } from "../../judge/index.ts";
import { buildBoardJudge, buildJudgePlans, startBoardPlanRuntime } from "../adapters.ts";
import type { BoardPlanRuntimeOptions } from "../adapters.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { ChatService } from "../../chat/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import type { Viewer } from "../../identities/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const cryptoMod = process.getBuiltinModule("node:crypto");
const fsPromises = process.getBuiltinModule("node:fs/promises");
const paths = process.getBuiltinModule("node:path");

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const TEN = 10;
const CONTEXT_WINDOW = 128_000;
const RM_RETRY_DELAY_MS = 50;
const JUDGE_TIMEOUT_MS = 30_000;
const AT = "2026-12-08T00:00:00.000Z";
const OWNER = userIdFromGithub(ONE);
const MEMBER = userIdFromGithub(TWO);
const OWNER_VIEWER: Viewer = { isOwner: true, user: { githubId: ONE, id: OWNER, login: "owner" } };
const MEMBER_VIEWER: Viewer = { isOwner: false, user: { githubId: TWO, id: MEMBER, login: "member" } };

type RunLauncher = NonNullable<BoardPlanRuntimeOptions["launcher"]>;
type RunSpec = Parameters<RunLauncher["startRun"]>[typeof ZERO];
type JudgeRunner = Parameters<typeof buildBoardJudge>[typeof ZERO]["runner"];
type JudgeRouter = ReturnType<typeof buildBoardJudge>;
type ChatEntry = ReturnType<SqliteChatStore["listEntriesAfter"]>[number];
type ReadonlyChatEntry = Omit<Readonly<ChatEntry>, "waiter"> & {
  readonly waiter: Readonly<NonNullable<ChatEntry["waiter"]>> | null;
};
type ReadonlyJudgeInput = Omit<Readonly<JudgeInput>, "pingSeqs"> & {
  readonly pingSeqs: readonly number[];
};
type JudgeScript = (input: ReadonlyJudgeInput, callIndex: number) => readonly JudgeMove[];

interface Stores {
  readonly cardId: CardId;
  readonly cardStore: SqliteCardStore;
  readonly cards: CardService;
  readonly chat: ChatService;
  readonly chatStore: SqliteChatStore;
  readonly kitchenDbPath: string;
  readonly kitchenStore: Readonly<KitchenStore>;
  readonly planStore: SqlitePlanStore;
}

interface Fakes {
  readonly getCalls: () => number;
  readonly launched: readonly RunSpec[];
  readonly launcher: RunLauncher;
  readonly runner: JudgeRunner;
}

function ownerLogin(): string {
  return "owner";
}

async function postTk(
  url: string,
  path: string,
  req: { readonly body: unknown; readonly token: string },
): Promise<number> {
  const headers = { authorization: `Bearer ${req.token}`, "content-type": "application/json" };
  const response = await fetch(`${url}${path}`, { body: JSON.stringify(req.body), headers, method: "POST" });
  return response.status;
}

function makeIds(): { readonly next: () => string } {
  let seq = ZERO;
  return {
    next: (): string => {
      seq += ONE;
      return `wiring-id-${String(seq).padStart(TEN, "0")}`;
    },
  };
}

function setupCard(cards: Readonly<Pick<CardService, "createCard" | "getOrCreateInvite" | "redeemInvite">>): CardId {
  const created = cards.createCard(OWNER_VIEWER, { title: "Slice 6 wiring card" });
  if (!created.ok || !isCardId(created.card.id)) {
    throw new Error("failed to create wiring card");
  }
  const invite = cards.getOrCreateInvite(OWNER_VIEWER, { cardId: created.card.id });
  if (invite.ok) {
    cards.redeemInvite(MEMBER_VIEWER, { token: invite.invite.token });
  }
  return created.card.id;
}

function openStores(dir: string): Stores {
  const cardStore = new SqliteCardStore(paths.join(dir, "board.db"));
  const chatStore = new SqliteChatStore(paths.join(dir, "board.db"));
  const clock = { now: (): Date => new Date(AT) };
  const ids = makeIds();
  const cards = new CardService({ clock, ids, store: cardStore });
  const kitchenDbPath = paths.join(dir, "kitchen.db");
  return {
    cardId: setupCard(cards),
    cardStore,
    cards,
    chat: new ChatService({ cards: cardStore, clock, ids, mailbox: chatStore, store: chatStore }),
    chatStore,
    kitchenDbPath,
    kitchenStore: new KitchenStore(kitchenDbPath),
    planStore: new SqlitePlanStore(kitchenDbPath),
  };
}

let slipCounter = ZERO;

interface ReadonlyViewer {
  readonly isOwner: boolean;
  readonly user: Readonly<Viewer["user"]>;
}

function postPing(
  stores: Readonly<Stores>,
  viewer: ReadonlyViewer,
  text: string,
): { readonly entryId: ChatEntryId; readonly seq: number } {
  slipCounter += ONE;
  const posted = stores.chat.postEntry(viewer, {
    cardId: stores.cardId,
    orderSlip: `slip-wiring-${String(slipCounter)}`,
    replyToId: null,
    text,
  });
  if (!posted.ok) {
    throw new Error(`failed to post ping: ${posted.reason}`);
  }
  const pingId = cryptoMod
    .createHash("sha256")
    .update(`board-waiter\0${stores.cardId}\0${posted.entry.id}`, "utf8")
    .digest("hex");
  stores.kitchenStore.insertEvent({
    actor: viewer.user.id,
    addressed: "direct",
    at: posted.entry.createdAt,
    channel: null,
    human: true,
    id: pingId,
    machine: "host-a",
    meta: { cardId: stores.cardId, entryId: posted.entry.id, seq: posted.entry.seq },
    source: "board",
    text: posted.entry.text,
    threads: [`board:${stores.cardId}`],
    url: null,
  });
  return { entryId: posted.entry.id, seq: posted.entry.seq };
}

function seedCardOrder(stores: Readonly<Stores>): void {
  postPing(stores, OWNER_VIEWER, "@waiter draft a plan");
}

function defaultScript(input: ReadonlyJudgeInput): readonly JudgeMove[] {
  const seq = input.pingSeqs[ZERO] ?? ONE;
  return [
    { kind: "reply", text: "Queuing planner now.", to: seq },
    { brief: "Draft rev 1", kind: "plan", to: seq },
  ];
}

function createFakes(script: JudgeScript = defaultScript): Fakes {
  const launched: RunSpec[] = [];
  let calls = ZERO;
  return {
    getCalls: (): number => calls,
    launched,
    launcher: {
      checkRun: async () => ({ errorText: null, exitCode: null, liveness: "running" as const }),
      startRun: async (spec: Readonly<RunSpec>): Promise<{ readonly handle: string }> => {
        launched.push(spec);
        return { handle: `fake-pid-${String(launched.length)}` };
      },
      stopRun: async (): Promise<void> => {
        await Promise.resolve();
      },
    },
    runner: {
      check: async (): Promise<{ readonly contextWindow: number; readonly model: string; readonly ready: true }> => ({
        contextWindow: CONTEXT_WINDOW,
        model: "fake/model",
        ready: true,
      }),
      run: async (input: ReadonlyJudgeInput): Promise<Awaited<ReturnType<JudgeRunner["run"]>>> => {
        calls += ONE;
        return {
          moves: [...script(input, calls)],
          ok: true,
          sessionFile: null,
          tokens: TEN,
        };
      },
    },
  };
}

function buildTeardown(
  stores: Readonly<Stores>,
  judgeRouter: Readonly<JudgeRouter>,
  stopRuntime: () => Promise<void>,
): (tmpDir: string) => Promise<void> {
  return async (tmpDir: string): Promise<void> => {
    try {
      await judgeRouter.stop();
      await stopRuntime();
      await judgeRouter.idle();
    } finally {
      stores.planStore.close();
      stores.chatStore.close();
      stores.cardStore.close();
      stores.kitchenStore.close();
      await fsPromises.rm(tmpDir, { force: true, maxRetries: TEN, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
    }
  };
}

function hasQueuedNote(stores: Readonly<Stores>): boolean {
  return stores.chatStore
    .listEntriesAfter(stores.cardId, ZERO)
    .some(
      (entry: ReadonlyChatEntry): boolean => entry.authorId === "waiter" && entry.text.includes("queued verification"),
    );
}

type PlanRuntime = Awaited<ReturnType<typeof startBoardPlanRuntime>>;

interface RuntimeBundle {
  readonly judgeRouter: JudgeRouter;
  readonly runtime: PlanRuntime;
}

async function openRuntimeBundle(stores: Readonly<Stores>, fakes: Readonly<Fakes>): Promise<RuntimeBundle> {
  let wakeDispatcher: (() => void) | null = null;
  const judgeRouter = buildBoardJudge({
    caps: { maxParallel: ONE, maxPerHour: TEN, timeoutMs: JUDGE_TIMEOUT_MS },
    cardStore: stores.cardStore,
    cards: stores.cards,
    chat: stores.chat,
    chatStore: stores.chatStore,
    guide: "Be concise.",
    ownerId: OWNER,
    ownerLogin,
    plans: buildJudgePlans(stores.planStore, (): void => {
      if (wakeDispatcher !== null) {
        wakeDispatcher();
      }
    }),
    runner: fakes.runner,
    store: stores.kitchenStore,
  });
  const runtime = await startBoardPlanRuntime({
    cards: stores.cards,
    chat: stores.chat,
    chatStore: stores.chatStore,
    kitchenStore: stores.kitchenStore,
    launcher: fakes.launcher,
    maxRuns: TWO,
    planStore: stores.planStore,
    wakeJudge: (): void => {
      judgeRouter.notify();
    },
  });
  ({ wakeDispatcher } = runtime);
  return { judgeRouter, runtime };
}

export type { Fakes, JudgeRouter, JudgeScript, ReadonlyJudgeInput, RunSpec, Stores };
export {
  MEMBER,
  MEMBER_VIEWER,
  OWNER,
  OWNER_VIEWER,
  buildTeardown,
  createFakes,
  hasQueuedNote,
  openRuntimeBundle,
  openStores,
  ownerLogin,
  postPing,
  postTk,
  seedCardOrder,
};
