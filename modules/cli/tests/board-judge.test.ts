import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../chat/index.ts";
import type { ChatEntry } from "../../chat/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { waiterReplyId } from "../../judge/index.ts";
import type { JudgeCaps, JudgeInput, JudgeOutcome, JudgeRunner } from "../../judge/index.ts";
import { SystemClock, SystemIds, SystemScheduler } from "../../platform/adapters.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { waiterPing } from "../../waiter/index.ts";
import { buildBoardJudge, judgeRunnerFromEnv, parseJudgeCaps, runCli } from "../adapters.ts";

const pi = vi.hoisted((): { runner: JudgeRunner | null } => ({ runner: null }));
vi.mock("../../judge/adapters.ts", () => ({
  PiJudgeRunner: class implements JudgeRunner {
    check(): ReturnType<JudgeRunner["check"]> {
      if (pi.runner === null) throw new Error("missing scripted Pi runner");
      return pi.runner.check();
    }

    run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome> {
      if (pi.runner === null) throw new Error("missing scripted Pi runner");
      return pi.runner.run(input, control);
    }
  },
  loadJudgeGuide: (): string => "test judge guide",
}));

function scriptedRunner(gate = Promise.resolve()) {
  const check: JudgeRunner["check"] = () => Promise.resolve({ ready: true, model: "scripted", contextWindow: 100_000 });
  const run = vi.fn(async ({ pingSeqs }: JudgeInput, _control: { signal: AbortSignal }): Promise<JudgeOutcome> => {
    await gate;
    return {
      ok: true,
      moves: pingSeqs.map((to) => ({ kind: "reply", to, text: "answer to " + String(to) })),
      tokens: null,
      sessionFile: null,
    };
  });
  return { check, run };
}

function makeWorld() {
  const home = mkdtempSync(join(tmpdir(), "tkitchen-board-judge-"));
  const boardDb = join(home, "board.db");
  const store = new KitchenStore(join(home, "kitchen.db"));
  const cardStore = new SqliteCardStore(boardDb);
  const chatStore = new SqliteChatStore(boardDb);
  const clock = new SystemClock();
  const ids = new SystemIds();
  const cards = new CardService({ store: cardStore, clock, ids });
  const chat = new ChatService({ store: chatStore, cards: cardStore, clock, ids });
  const authorId = userIdFromGithub(1);
  const cardId = ids.next();
  if (!isCardId(cardId)) throw new Error("malformed card id");
  const now = clock.now().toISOString();
  cardStore.createCard({
    id: cardId,
    title: "Card",
    ownerId: authorId,
    column: "todo",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  });
  const logs: string[] = [];
  const publishChatEntry = vi.fn<(entry: ChatEntry) => void>();
  return {
    home,
    store,
    chatStore,
    cardId,
    logs,
    publishChatEntry,
    build(runner: JudgeRunner, caps: JudgeCaps = parseJudgeCaps({})) {
      return buildBoardJudge({
        store,
        chat,
        chatStore,
        cardStore,
        cards,
        live: undefined,
        publishChatEntry,
        ownerLogin: () => "owner",
        runner,
        caps,
        log: (text) => logs.push(text),
      });
    },
    ping() {
      const id = ids.next();
      if (!isChatEntryId(id)) throw new Error("malformed chat entry id");
      const at = clock.now();
      const createdAt = at.toISOString();
      const text = "@waiter what next?";
      const entry = chatStore.appendEntry({
        id,
        cardId,
        authorId,
        authorLogin: "owner",
        text,
        createdAt,
        orderSlip: id,
        replyToId: null,
        mentionsWaiter: true,
      });
      const trigger = waiterPing(
        {
          entryId: id,
          cardId,
          seq: entry.seq,
          authorId,
          text,
          createdAt,
          status: "pending",
          attempts: 0,
          dueAt: createdAt,
        },
        "test-machine",
      );
      store.insertEvent(trigger);
      chatStore.markDelivered(id, at);
      return { entry, trigger };
    },
    close() {
      chatStore.close();
      cardStore.close();
      store.close();
      rmSync(home, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
    },
  };
}

it("restart posts an unposted judgment exactly once", async () => {
  const world = makeWorld();
  try {
    const { entry, trigger } = world.ping();
    const { cardId, store } = world;
    const sessionId = "seeded-session";
    const at = entry.createdAt;
    const deadlineAt = new Date(Date.parse(at) + 180_000).toISOString();
    const triggerIds = [trigger.id];
    expect(store.takeHold(cardId, sessionId, at)).toBe(true);
    store.startSession({ id: sessionId, cardId, triggerIds, startedAt: at, deadlineAt });
    expect(
      store.applyJudgment({
        sessionId,
        token: sessionId,
        triggerIds,
        now: at,
        tokens: null,
        sessionFile: null,
        movesJson: JSON.stringify([{ kind: "reply", to: entry.seq, text: "seeded answer" }]),
        dispositions: [
          {
            eventId: trigger.id,
            thread: "board:" + cardId,
            consumer: "judge",
            filtered: false,
            outcome: "replied",
            outcomeEventId: null,
            ruleId: "judge-v1",
            policyVersion: 1,
            handbacks: [],
            at,
            meta: { judgmentId: sessionId, tokens: null, sessionFile: null },
          },
        ],
      }),
    ).toBe("applied");
    expect(store.unpostedSessions()).toMatchObject([{ id: sessionId, postOutcome: null }]);
    const runner = scriptedRunner();
    for (let restart = 0; restart < 2; restart += 1) {
      const router = world.build(runner);
      await router.start();
      await router.stop();
      await router.idle();
      expect(world.chatStore.listEntriesAfter(cardId, entry.seq)).toMatchObject([
        { id: waiterReplyId(sessionId, 0), replyToId: entry.id, authorLogin: "waiter", text: "seeded answer" },
      ]);
      expect(world.publishChatEntry).toHaveBeenCalledTimes(1);
      expect(store.unpostedSessions()).toEqual([]);
      expect(store.pingAnswers()).toMatchObject([{ state: "judged", posted: true }]);
      expect(world.chatStore.waiterLabel(entry.id)?.status).toBe("replied");
    }
    expect(runner.run).not.toHaveBeenCalled();
  } finally {
    world.close();
  }
});

it("no model set means no waiter on this host", async () => {
  const world = makeWorld();
  const router = world.build(judgeRunnerFromEnv({}));
  try {
    await router.start();
    const { entry } = world.ping();
    router.notify();
    await router.idle();
    expect(world.chatStore.waiterLabel(entry.id)).toMatchObject({
      status: "not_answered",
      reason: "no waiter on this host",
    });
    expect(world.logs).toEqual(["waiter: no judge on this host (TKITCHEN_JUDGE_MODEL is not set)"]);
  } finally {
    await router.stop();
    await router.idle();
    world.close();
  }
});

it("judge caps from env", async () => {
  const log = vi.fn<(message: string) => void>();
  const caps = parseJudgeCaps({ TKITCHEN_JUDGE_MAX_PER_HOUR: "2", TKITCHEN_JUDGE_TIMEOUT_S: "abc" }, log);
  expect(caps).toEqual({ maxParallel: 1, maxPerHour: 2, timeoutMs: 180_000 });
  expect(log.mock.calls).toEqual([["TKITCHEN_JUDGE_TIMEOUT_S is not a positive integer; using 180"]]);
  expect(parseJudgeCaps({})).toEqual({ maxParallel: 1, maxPerHour: 10, timeoutMs: 180_000 });
  const world = makeWorld();
  const runner = scriptedRunner();
  const router = world.build(runner, caps);
  try {
    await router.start();
    for (const status of ["replied", "replied", "not_answered"]) {
      const { entry } = world.ping();
      router.notify();
      await router.idle();
      expect(world.chatStore.waiterLabel(entry.id)).toMatchObject({
        status,
        ...(status === "not_answered" ? { reason: "waiter limit reached, try later" } : {}),
      });
    }
    expect(runner.run).toHaveBeenCalledTimes(2);
  } finally {
    await router.stop();
    await router.idle();
    world.close();
  }
});

it("shutdown aborts before releasing the board lock and leaves the ping for restart", async () => {
  if (!existsSync(join("dist", "web", "index.html"))) {
    execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], { stdio: "inherit" });
  }
  const world = makeWorld();
  const { entry } = world.ping();
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runner = scriptedRunner(gate);
  pi.runner = runner;
  vi.stubEnv("TKITCHEN_HOME", world.home);
  vi.stubEnv("TKITCHEN_GITHUB_CLIENT_ID", "test-client");
  vi.stubEnv("TKITCHEN_GITHUB_CLIENT_SECRET", "test-secret");
  vi.stubEnv("TKITCHEN_BOARD_OWNER_GITHUB_ID", "1");
  vi.stubEnv("TKITCHEN_BOARD_PUBLIC_URL", undefined);
  vi.stubEnv("TKITCHEN_JUDGE_MODEL", "test/scripted");
  const log = vi.spyOn(console, "log");
  const error = vi.spyOn(console, "error");
  const board = runCli(["board", "--port", "0"]);
  let stopSent = false;
  try {
    await vi.waitFor(() => expect(log.mock.calls.some(([line]) => String(line).startsWith("board at "))).toBe(true));
    expect(runner.run).toHaveBeenCalledOnce();
    expect(world.chatStore.waiterLabel(entry.id)?.status).toBe("thinking");
    expect(existsSync(join(world.home, "board.lock"))).toBe(true);
    process.emit("SIGTERM");
    stopSent = true;
    await new SystemScheduler().sleep(0);
    expect(existsSync(join(world.home, "board.lock"))).toBe(true);
    expect(runner.run.mock.calls[0]?.[1].signal.aborted).toBe(true);
    release();
    await expect(board).resolves.toBe(0);
    expect(world.store.pingAnswers()).toEqual([]);
    expect(world.store.listDispositions({ consumer: "judge" })).toEqual([]);
    expect(error.mock.calls.flat().join("\n")).not.toContain("database is not open");
    expect(existsSync(join(world.home, "board.lock"))).toBe(false);
    const restarted = world.build(scriptedRunner());
    await restarted.start();
    await restarted.idle();
    expect(world.chatStore.waiterLabel(entry.id)?.status).toBe("replied");
    await restarted.stop();
  } finally {
    release();
    if (!stopSent) process.emit("SIGTERM");
    await Promise.allSettled([board]);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    pi.runner = null;
    world.close();
  }
}, 30_000);
