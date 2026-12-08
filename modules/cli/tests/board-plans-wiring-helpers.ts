import type { BoardPlanRuntimeOptions, buildBoardJudge } from "../adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { ChatService } from "../../chat/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import type { Viewer } from "../../identities/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const cryptoMod = process.getBuiltinModule("node:crypto");
const fsPromises = process.getBuiltinModule("node:fs/promises");
const paths = process.getBuiltinModule("node:path");

const ZERO = 0;
const ONE = 1;
const TEN = 10;
const CONTEXT_WINDOW = 128_000;
const RM_RETRY_DELAY_MS = 50;
const AT = "2026-12-08T00:00:00.000Z";
const PLAN_KEY = "plan-wiring-0001";
const OWNER = userIdFromGithub(ONE);
const OWNER_VIEWER: Viewer = { isOwner: true, user: { githubId: ONE, id: OWNER, login: "owner" } };

type RunLauncher = NonNullable<BoardPlanRuntimeOptions["launcher"]>;
type RunSpec = Parameters<RunLauncher["startRun"]>[typeof ZERO];
type JudgeRunner = Parameters<typeof buildBoardJudge>[typeof ZERO]["runner"];
type JudgeRouter = ReturnType<typeof buildBoardJudge>;
type ChatEntry = ReturnType<SqliteChatStore["listEntriesAfter"]>[number];
type ReadonlyChatEntry = Omit<Readonly<ChatEntry>, "waiter"> & {
  readonly waiter: Readonly<NonNullable<ChatEntry["waiter"]>> | null;
};

interface Stores {
  readonly cardId: CardId;
  readonly cardStore: SqliteCardStore;
  readonly cards: CardService;
  readonly chat: ChatService;
  readonly chatStore: SqliteChatStore;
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

function openStores(dir: string): Stores {
  let seq = ZERO;
  const cardStore = new SqliteCardStore(paths.join(dir, "board.db"));
  const chatStore = new SqliteChatStore(paths.join(dir, "board.db"));
  const clock = { now: (): Date => new Date(AT) };
  const ids = {
    next: (): string => {
      seq += ONE;
      return `wiring-id-${String(seq)}`;
    },
  };
  const cards = new CardService({ clock, ids, store: cardStore });
  const created = cards.createCard(OWNER_VIEWER, { title: "Slice 5 wiring card" });
  if (!created.ok || !isCardId(created.card.id)) {
    throw new Error("failed to create wiring card");
  }
  return {
    cardId: created.card.id,
    cardStore,
    cards,
    chat: new ChatService({ cards: cardStore, clock, ids, mailbox: chatStore, store: chatStore }),
    chatStore,
    kitchenStore: new KitchenStore(paths.join(dir, "kitchen.db")),
    planStore: new SqlitePlanStore(paths.join(dir, "kitchen.db")),
  };
}

function seedCardOrder(stores: Stores): void {
  const posted = stores.chat.postEntry(OWNER_VIEWER, {
    cardId: stores.cardId,
    orderSlip: "slip-wiring-0001",
    replyToId: null,
    text: "@waiter draft a plan",
  });
  if (!posted.ok || !isPlanId(PLAN_KEY)) {
    throw new Error("failed to seed card order");
  }
  stores.planStore.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: stores.cardId, id: PLAN_KEY, repo: null });
  const pingId = cryptoMod
    .createHash("sha256")
    .update(`board-waiter\0${stores.cardId}\0${posted.entry.id}`, "utf8")
    .digest("hex");
  stores.kitchenStore.insertEvent({
    actor: OWNER,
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
}

function createFakes(): Fakes {
  const launched: RunSpec[] = [];
  let calls = ZERO;
  return {
    getCalls: (): number => calls,
    launched,
    launcher: {
      checkRun: async (): Promise<"running"> => "running",
      startRun: async (spec: Readonly<RunSpec>): Promise<{ readonly handle: string }> => {
        launched.push(spec);
        return { handle: `fake-pid-${String(launched.length)}` };
      },
    },
    runner: {
      check: async (): Promise<{ readonly contextWindow: number; readonly model: string; readonly ready: true }> => ({
        contextWindow: CONTEXT_WINDOW,
        model: "fake/model",
        ready: true,
      }),
      run: async (): Promise<Awaited<ReturnType<JudgeRunner["run"]>>> => {
        calls += ONE;
        return {
          moves: [
            { kind: "reply", text: "Queuing planner now.", to: ONE },
            { brief: "Draft rev 1", kind: "plan" },
          ],
          ok: true,
          sessionFile: null,
          tokens: TEN,
        };
      },
    },
  };
}

function buildTeardown(
  stores: Stores,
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

function hasQueuedNote(stores: Stores): boolean {
  return stores.chatStore
    .listEntriesAfter(stores.cardId, ZERO)
    .some(
      (entry: ReadonlyChatEntry): boolean => entry.authorId === "waiter" && entry.text.includes("queued verification"),
    );
}

export type { Fakes, JudgeRouter, RunSpec, Stores };
export { PLAN_KEY, buildTeardown, createFakes, hasQueuedNote, openStores, ownerLogin, postTk, seedCardOrder };
