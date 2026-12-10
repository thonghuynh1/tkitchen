import { existsSync } from "node:fs";
import { join } from "node:path";
import { FileConfig, ConfigError } from "../../../config/adapters.ts";
import { KitchenStore } from "../../../triggers/adapters.ts";
import {
  BackgroundScheduler,
  InterruptibleScheduler,
  kitchenHome,
  machineName,
  SystemClock,
  SystemIds,
} from "../../../platform/adapters.ts";
import { runRounds, serve } from "../../../rounds/index.ts";
import { FileLock } from "../../../lock/adapters.ts";
import { GitRepoImpl, GIT_TIMEOUT_MS } from "../../../git/adapters.ts";
import { ForgeByKind } from "../../../forge/adapters.ts";
import { getNotices, formatNotices, getHistory, formatHistory } from "../../../notices/index.ts";
import { exportLines, serializeExportLines, InvalidCursorError } from "../../../export/index.ts";
import { ReadOnlyExportStore } from "../../../export/adapters.ts";
import { startBoardServer } from "../../../board-http/adapters.ts";
import type { CardId } from "../../../cards/index.ts";
import { CardService } from "../../../cards/index.ts";
import { SqliteCardStore } from "../../../cards/adapters.ts";
import { ChatService, wireChatEntry } from "../../../chat/index.ts";
import type { ChatEntry } from "../../../chat/index.ts";
import { SqliteChatStore } from "../../../chat/adapters.ts";
import { IdentityService, normalizeOwnerId } from "../../../identities/index.ts";
import type { UserId } from "../../../identities/index.ts";
import { LiveGitHubOAuth, SqliteIdentityStore } from "../../../identities/adapters.ts";
import { InMemoryLiveHub } from "../../../live/index.ts";
import { Deliverer, waiterLabelOf } from "../../../waiter/index.ts";
import type { JudgePlans, JudgeRouter, JudgeStore } from "../../../judge/index.ts";
import { closeStores, openJudgeStore } from "./board-stores.ts";
import { normalizePublicUrl, parseCommand, USAGE } from "../parse.ts";
import { resolveResumeCap, roleGuide } from "../../../judge/index.ts";
import { SqlitePlanStore } from "../../../plans/adapters.ts";
import { runTk } from "./tk-client.ts";
import { startBoardPlanRuntime } from "./board-plans.ts";

const EXIT_OK = 0;
const EXIT_USAGE = 2;
const RADIX = 10;

function storePath(): string {
  return join(kitchenHome(), "kitchen.db");
}

function gitTimeoutMs(): number {
  const raw = process.env["TKITCHEN_GIT_TIMEOUT_MS"];
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, RADIX);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : GIT_TIMEOUT_MS;
}

async function heldText(lock: FileLock): Promise<string> {
  const pid = await lock.holderPid();
  return pid === null ? "already running" : "already running (pid " + pid + ")";
}

async function loadConfig(config: FileConfig): Promise<boolean> {
  try {
    await config.load();
    return true;
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      return false;
    }
    throw e;
  }
}

async function runServe(): Promise<number> {
  const config = new FileConfig();
  if (!(await loadConfig(config))) return EXIT_USAGE;
  const scheduler = new InterruptibleScheduler();
  let stopRequested = false;
  const onSignal = (): void => {
    stopRequested = true;
    scheduler.interrupt();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const lock = new FileLock();
  const store = new KitchenStore(storePath());
  try {
    const served = await serve({
      config,
      store,
      clock: new SystemClock(),
      machine: machineName(),
      makeGit: (repo) => new GitRepoImpl(repo.path, { timeoutMs: gitTimeoutMs() }),
      forge: new ForgeByKind(),
      scheduler,
      lock,
      shouldStop: () => stopRequested,
    });
    if (served.kind === "held") {
      console.error(served.pid === null ? "already running" : "already running (pid " + served.pid + ")");
      return 1;
    }
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    store.close();
  }
}

function envText(name: string): string | undefined {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? undefined : raw;
}

type BoardSignIn =
  | {
      ok: true;
      identities: IdentityService | undefined;
      store: SqliteIdentityStore | undefined;
      ownerId: UserId | null;
    }
  | { ok: false; complaint: string };

function boardSignIn(): BoardSignIn {
  const clientId = envText("TKITCHEN_GITHUB_CLIENT_ID");
  const clientSecret = envText("TKITCHEN_GITHUB_CLIENT_SECRET");
  if (clientId === undefined && clientSecret === undefined) {
    console.error("sign-in is off: set TKITCHEN_GITHUB_CLIENT_ID and TKITCHEN_GITHUB_CLIENT_SECRET to turn it on");
    return { ok: true, identities: undefined, store: undefined, ownerId: null };
  }
  if (clientId === undefined || clientSecret === undefined) {
    return { ok: false, complaint: "TKITCHEN_GITHUB_CLIENT_ID and TKITCHEN_GITHUB_CLIENT_SECRET must be set together" };
  }
  const ownerText = envText("TKITCHEN_BOARD_OWNER_GITHUB_ID");
  const ownerId = normalizeOwnerId(ownerText);
  if (ownerText !== undefined && ownerId === null) {
    return { ok: false, complaint: "TKITCHEN_BOARD_OWNER_GITHUB_ID needs a numeric GitHub id" };
  }
  if (ownerId === null) console.error("no host owner: set TKITCHEN_BOARD_OWNER_GITHUB_ID so one person is the owner");
  const store = new SqliteIdentityStore(join(kitchenHome(), "board.db"));
  const identities = new IdentityService({
    store,
    oauth: new LiveGitHubOAuth({ clientId, clientSecret }),
    clock: new SystemClock(),
    ids: new SystemIds(),
    ownerId,
  });
  return { ok: true, identities, store, ownerId };
}

interface BoardChat {
  chatStore: SqliteChatStore;
  kitchenStore: KitchenStore;
  chat: ChatService;
  deliverer: Deliverer;
  router: JudgeRouter;
  retryJudgePing: JudgeRouter["retry"];
  onCardArchived: JudgeRouter["cardArchived"];
  publishChatEntry: ((entry: ChatEntry) => void) | undefined;
}

interface BoardJudgeOptions {
  store: JudgeStore;
  plans?: JudgePlans;
  ownerId: UserId | null;
  ownerLogin: () => string | null;
  log: (message: string) => void;
}

function judgeWithResumeCap(judge: Readonly<BoardJudgeOptions>, env: Readonly<NodeJS.ProcessEnv>): BoardJudgeOptions {
  if (!judge.plans) {
    return judge;
  }
  return {
    ...judge,
    plans: { ...judge.plans, resumeCapTokens: resolveResumeCap(env["TKITCHEN_RESUME_CAP_TOKENS"]) },
  };
}

async function boardChat(
  boardDb: string,
  cardStore: SqliteCardStore,
  cards: CardService,
  live: InMemoryLiveHub | undefined,
  judge: BoardJudgeOptions,
): Promise<BoardChat> {
  const { buildBoardJudge, judgeRunnerFromEnv, parseJudgeCaps } = await import("./board-judge.ts");
  const chatStore = new SqliteChatStore(boardDb);
  const kitchenStore = new KitchenStore(storePath(), { busyTimeoutMs: 0 });
  let deliverer: Deliverer | undefined;
  const chat = new ChatService({
    store: chatStore,
    cards: cardStore,
    clock: new SystemClock(),
    ids: new SystemIds(),
    onWaiterLetter: () => {
      deliverer?.wake();
    },
    mailbox: chatStore,
  });
  const publishChatEntry = live === undefined ? undefined : buildPublishChatEntry(cards, live);
  const { env } = process;
  const router = buildBoardJudge({
    ...judgeWithResumeCap(judge, env),
    runner: judgeRunnerFromEnv(env),
    caps: parseJudgeCaps(env, judge.log),
    chat,
    chatStore,
    cardStore,
    cards,
    live,
    publishChatEntry,
  });
  deliverer = new Deliverer({
    mailbox: chatStore,
    inbox: {
      insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
      hasTrigger: (key) => kitchenStore.hasEvent(key),
    },
    clock: new SystemClock(),
    scheduler: new BackgroundScheduler(),
    machine: machineName(),
    onChange: (letter, status) => {
      if (status !== "delivered" && status !== "failed") return;
      try {
        const label = chatStore.waiterLabel(letter.entryId) ?? waiterLabelOf(status, null, null, 0);
        live?.broadcast(cards.listMemberIds(letter.cardId), "waiter_status", {
          cardId: letter.cardId,
          entryId: letter.entryId,
          ...label,
        });
      } finally {
        if (status === "delivered") router.notify();
      }
    },
  });
  return {
    chatStore,
    kitchenStore,
    chat,
    deliverer,
    router,
    publishChatEntry,
    retryJudgePing: (card, entry) => router.retry(card, entry),
    onCardArchived: (card) => router.cardArchived(card),
  };
}

function boardPublicUrl(
  publicUrlWord: string | undefined,
): { ok: true; publicUrl: string | undefined } | { ok: false } {
  const publicUrlEnv = envText("TKITCHEN_BOARD_PUBLIC_URL");
  const publicUrl =
    publicUrlWord ?? (publicUrlEnv === undefined ? undefined : (normalizePublicUrl(publicUrlEnv) ?? undefined));
  if (publicUrlWord === undefined && publicUrlEnv !== undefined && publicUrl === undefined) return { ok: false };
  return { ok: true, publicUrl };
}

function boardStopSignal(): { stopped: Promise<void>; dispose: () => void; isStopped: () => boolean } {
  let dispose = (): void => undefined;
  let stoppedFlag = false;
  const stopped = new Promise<void>((resolve) => {
    const onSignal = (): void => {
      stoppedFlag = true;
      resolve();
    };
    dispose = (): void => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
  return {
    dispose,
    isStopped: () => stoppedFlag,
    stopped,
  };
}

export function buildPublishChatEntry(cards: CardService, live: InMemoryLiveHub): (entry: ChatEntry) => void {
  return (entry) => {
    live.broadcast(cards.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) });
  };
}

async function runBoard(port: number, host: string, publicUrlWord: string | undefined): Promise<number> {
  const lock = new FileLock(undefined, "board.lock");
  if ((await lock.acquire()) === "held") {
    const pid = await lock.holderPid();
    console.error(pid === null ? "board already running" : "board already running (pid " + pid + ")");
    return 1;
  }
  const unguard = await lock.guardUntilExit();
  try {
    return await runBoardLocked(port, host, publicUrlWord);
  } finally {
    await lock.release();
    await unguard();
  }
}

function logLine(text: string): void {
  console.log(text);
}

async function runBoardLocked(port: number, host: string, publicUrlWord: string | undefined): Promise<number> {
  const webRoot = join(import.meta.dirname, "..", "..", "..", "..", "dist", "web");
  if (!existsSync(join(webRoot, "index.html"))) {
    console.error("board page not built: run npm run build:web first");
    return 1;
  }
  const resolvedPublicUrl = boardPublicUrl(publicUrlWord);
  if (!resolvedPublicUrl.ok) {
    console.error("TKITCHEN_BOARD_PUBLIC_URL needs an http or https URL");
    return EXIT_USAGE;
  }
  const publicUrl = resolvedPublicUrl.publicUrl;
  const signIn = boardSignIn();
  if (!signIn.ok) {
    console.error(signIn.complaint);
    return EXIT_USAGE;
  }
  const boardDb = join(kitchenHome(), "board.db");
  const cardStore = signIn.identities === undefined ? undefined : new SqliteCardStore(boardDb);
  const cards =
    cardStore === undefined
      ? undefined
      : new CardService({ store: cardStore, clock: new SystemClock(), ids: new SystemIds() });
  const live = signIn.identities === undefined ? undefined : new InMemoryLiveHub();
  const stop = boardStopSignal();
  const judgeStore = await openJudgeStore(storePath(), stop);
  if (judgeStore === null) {
    stop.dispose();
    closeStores([cardStore, signIn.store]);
    return EXIT_OK;
  }
  const planStore = new SqlitePlanStore(storePath());
  const { buildJudgePlans } = await import("./board-judge.ts");
  let wakeDispatcher: (() => void) | null = null;
  let releaseCard: ((card: CardId) => void) | null = null;
  const boardChatParts =
    cardStore === undefined || cards === undefined
      ? undefined
      : await boardChat(boardDb, cardStore, cards, live, {
          store: judgeStore,
          plans: buildJudgePlans(
            planStore,
            () => {
              if (wakeDispatcher !== null) {
                wakeDispatcher();
              }
            },
            (card) => {
              if (releaseCard !== null) {
                releaseCard(card);
              }
            },
          ),
          ownerId: signIn.ownerId,
          ownerLogin: () => (signIn.ownerId === null ? null : (signIn.store?.getUser(signIn.ownerId)?.login ?? null)),
          log: logLine,
        });
  const { chatStore, kitchenStore, deliverer, chat, router, publishChatEntry, retryJudgePing, onCardArchived } =
    boardChatParts ?? {};
  const planRuntime = await startBoardPlanRuntime({
    cards,
    chat,
    chatStore,
    kitchenStore: kitchenStore ?? judgeStore,
    log: logLine,
    planStore,
    publishChatEntry,
    env: process.env,
    sessionRoot: join(kitchenHome(), "sessions", "runs"),
    wakeJudge: (): void => {
      if (router) {
        router.notify();
      }
    },
  });
  ({ wakeDispatcher } = planRuntime);
  releaseCard = (card: CardId): void => {
    planRuntime.planRouter.onCardReleased(card);
  };
  const board = await startBoardServer({
    port,
    host,
    webRoot,
    publicUrl,
    identities: signIn.identities,
    cards,
    chat,
    live,
    publishChatEntry,
    retryJudgePing,
    onCardArchived,
  });
  try {
    deliverer?.wake();
    await Promise.race([router?.start(), stop.stopped]);
    if (!stop.isStopped()) {
      await planRuntime.start();
      console.log("board at " + board.url);
      if (signIn.identities !== undefined) console.log("sign-in via " + board.publicUrl);
      await stop.stopped;
    }
  } finally {
    stop.dispose();
    try {
      await router?.stop();
      await planRuntime.stop();
      deliverer?.stop();
      await router?.idle();
    } finally {
      await board.close();
      planStore.close();
      chatStore?.close();
      cardStore?.close();
      kitchenStore?.close();
      judgeStore.close();
      signIn.store?.close();
    }
  }
  return 0;
}

async function runRoundCommand(onlyRepo: string | undefined): Promise<number> {
  const config = new FileConfig();
  if (!(await loadConfig(config))) return EXIT_USAGE;
  const lock = new FileLock();
  if ((await lock.acquire()) === "held") {
    console.error(await heldText(lock));
    return 1;
  }
  const store = new KitchenStore(storePath());
  try {
    const rounds = await runRounds(
      {
        config,
        store,
        clock: new SystemClock(),
        machine: machineName(),
        makeGit: (repo) => new GitRepoImpl(repo.path, { timeoutMs: gitTimeoutMs() }),
        forge: new ForgeByKind(),
      },
      onlyRepo,
    );
    return rounds.ok ? 0 : 1;
  } finally {
    store.close();
    await lock.release();
  }
}

async function writeLine(line: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const flushed = process.stdout.write(line + "\n", (error?: Error | null) => {
      if (error) reject(error);
    });
    if (flushed) {
      resolve();
      return;
    }
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const cleanup = (): void => {
      process.stdout.off("drain", onDrain);
      process.stdout.off("error", onError);
    };
    process.stdout.once("drain", onDrain);
    process.stdout.once("error", onError);
  });
}

async function runExport(after: string | undefined): Promise<number> {
  const store = new ReadOnlyExportStore(storePath());
  try {
    let lines: string[];
    try {
      lines = serializeExportLines(exportLines(store, { machine: machineName(), after }));
    } catch (e) {
      if (e instanceof InvalidCursorError) {
        console.error("invalid cursor");
        return EXIT_USAGE;
      }
      throw e;
    }
    for (const line of lines) await writeLine(line);
    return 0;
  } finally {
    store.close();
  }
}

async function runNotices(json: boolean, history: boolean): Promise<number> {
  const store = new KitchenStore(storePath());
  try {
    if (history) {
      const past = getHistory(store);
      if (json) console.log(JSON.stringify(past));
      else {
        const text = formatHistory(past);
        if (text !== "") console.log(text);
      }
      return 0;
    }
    const open = getNotices(store, new FileConfig().configPath);
    if (json) console.log(JSON.stringify({ notices: open.notices, rounds: open.rounds }));
    else {
      const text = formatNotices(open);
      if (text !== "") console.log(text);
    }
    return 0;
  } finally {
    store.close();
  }
}

function reportUsage(refused: { readonly complaint: string | null; readonly showUsage: boolean }): number {
  if (refused.complaint !== null) console.error(refused.complaint);
  if (refused.showUsage) console.error(USAGE);
  return EXIT_USAGE;
}

export async function runCli(words: readonly string[]): Promise<number> {
  const parsed = parseCommand(words);
  if (!parsed.ok) {
    return reportUsage(parsed);
  }
  const command = parsed.command;
  switch (command.kind) {
    case "help":
      console.log(USAGE);
      return 0;
    case "guide": {
      await writeLine(roleGuide(command.role).trimEnd());
      return EXIT_OK;
    }
    case "export":
      return runExport(command.after);
    case "board":
      return runBoard(command.port, command.host, command.publicUrl);
    case "serve":
      return runServe();
    case "round":
      return runRoundCommand(command.onlyRepo);
    case "notices":
      return runNotices(command.json, command.history);
    case "tk": {
      return runTk(command.request, {
        env: envText,
        print: writeLine,
        warn: (text) => {
          process.stderr.write(`${text}\n`);
        },
      });
    }
  }
}
