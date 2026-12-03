import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../chat/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { JudgeRouter } from "../../judge/index.ts";
import type { JudgeReadiness } from "../../judge/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterLabelOf, waiterPing, waiterPingId } from "../../waiter/index.ts";
import type { LetterStatus, WaiterLetter } from "../../waiter/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer, BoardServerOptions } from "../index.ts";

class FakeGitHub implements GitHubOAuthPort {
  private readonly profiles: Record<string, GitHubProfile>;

  constructor(profiles: Record<string, GitHubProfile>) {
    this.profiles = profiles;
  }
  authorizeUrl(input: { state: string; redirectUri: string }): string {
    const params = new URLSearchParams({ state: input.state, redirect_uri: input.redirectUri });
    return "https://github.test/authorize?" + params.toString();
  }
  exchangeCode(input: { code: string }): Promise<GitHubProfile> {
    const profile = this.profiles[input.code];
    return profile === undefined ? Promise.reject(new Error("bad code")) : Promise.resolve(profile);
  }
}

class CountingIds {
  private counter = 0;
  next(): string {
    this.counter += 1;
    return "00000000-0000-4000-8000-" + String(this.counter).padStart(12, "0");
  }
}

const fixedClock = { now: (): Date => new Date(1_700_000_000_000) };
const systemClock = { now: (): Date => new Date() };
const systemScheduler = {
  sleep: (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
};

let home: string;
let identityStore: SqliteIdentityStore;
let cardStore: SqliteCardStore;
let chatStore: SqliteChatStore;
let kitchenStore: KitchenStore;
let board: BoardServer;
let retryJudgePing: BoardServerOptions["retryJudgePing"];
let onCardArchived: BoardServerOptions["onCardArchived"];
let deliverer: Deliverer;
let liveHub: InMemoryLiveHub;
let cardServiceRef: CardService;

interface SseFrame {
  kind: string;
  data: Record<string, unknown>;
}
interface SseClient {
  nextFrame(timeoutMs?: number): Promise<SseFrame | null>;
  close(): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function readJson(res: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await res.json();
  if (!isRecord(parsed)) throw new Error("expected json object");
  return parsed;
}
function recordProp(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = obj[key];
  if (!isRecord(value)) throw new Error("expected object prop " + key);
  return value;
}
function stringProp(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string") throw new Error("expected string prop " + key);
  return value;
}
function cookieValue(setCookies: string[], name: string): string {
  const found = setCookies.find((c) => c.startsWith(name + "="));
  if (found === undefined) throw new Error("no cookie " + name);
  return found.slice(name.length + 1).split(";")[0] ?? "";
}
async function signIn(code: string): Promise<string> {
  const startRes = await fetch(board.url + "/v1/auth/github?returnTo=%2F", { redirect: "manual" });
  const location = new URL(startRes.headers.get("location") ?? "");
  const state = location.searchParams.get("state") ?? "";
  const set = startRes.headers.getSetCookie();
  const oauthJar =
    "tkitchen_oauth_state=" +
    cookieValue(set, "tkitchen_oauth_state") +
    "; tkitchen_oauth_return=" +
    cookieValue(set, "tkitchen_oauth_return");
  const cbRes = await fetch(board.url + "/v1/auth/github/callback?code=" + code + "&state=" + state, {
    redirect: "manual",
    headers: { cookie: oauthJar },
  });
  return "tkitchen_session=" + cookieValue(cbRes.headers.getSetCookie(), "tkitchen_session");
}

beforeEach(async () => {
  retryJudgePing = undefined;
  onCardArchived = undefined;
  home = await mkdtemp(join(tmpdir(), "tkitchen-board-waiter-"));
  await writeFile(join(home, "index.html"), "<h1>board page</h1>\n");
  const boardPath = join(home, "board.db");
  identityStore = new SqliteIdentityStore(boardPath);
  cardStore = new SqliteCardStore(boardPath);
  chatStore = new SqliteChatStore(boardPath);
  kitchenStore = new KitchenStore(join(home, "kitchen.db"), { busyTimeoutMs: 0 });
  const identities = new IdentityService({
    store: identityStore,
    oauth: new FakeGitHub({
      owner: { githubId: 1, login: "owner" },
      alice: { githubId: 2, login: "alice" },
      bob: { githubId: 4, login: "bob" },
    }),
    clock: fixedClock,
    ids: new CountingIds(),
    ownerId: userIdFromGithub(1),
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds() });
  cardServiceRef = cards;
  liveHub = new InMemoryLiveHub();
  const makeDeliverer = (backoffMs?: readonly number[]): Deliverer =>
    new Deliverer({
      mailbox: chatStore,
      inbox: {
        insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
        hasTrigger: (key) => kitchenStore.hasEvent(key),
      },
      clock: systemClock,
      scheduler: systemScheduler,
      machine: "board-test-machine",
      ...(backoffMs === undefined ? {} : { backoffMs }),
      onChange: (letter: WaiterLetter, status: LetterStatus) => {
        if (status !== "delivered" && status !== "failed") return;
        const label = chatStore.waiterLabel(letter.entryId) ?? waiterLabelOf(status, null, null, 0);
        liveHub.broadcast(cardServiceRef.listMemberIds(letter.cardId), "waiter_status", {
          cardId: letter.cardId,
          entryId: letter.entryId,
          status: label.status,
          ...(label.reason === undefined ? {} : { reason: label.reason }),
          rev: label.rev,
        });
      },
    });
  deliverer = makeDeliverer();
  makeTestDeliverer = makeDeliverer;
  const chat = new ChatService({
    store: chatStore,
    cards: cardStore,
    clock: fixedClock,
    ids: new CountingIds(),
    onWaiterLetter: () => {
      deliverer.wake();
    },
    mailbox: chatStore,
  });
  board = await startBoardServer({
    port: 0,
    host: "127.0.0.1",
    webRoot: home,
    identities,
    cards,
    chat,
    live: liveHub,
    retryJudgePing: (card, entry) => retryJudgePing?.(card, entry) ?? Promise.resolve("not-retryable"),
    onCardArchived: (card) => onCardArchived?.(card),
  });
});

let makeTestDeliverer: (backoffMs?: readonly number[]) => Deliverer;

async function openSse(session: string): Promise<SseClient> {
  const controller = new AbortController();
  const res = await fetch(board.url + "/v1/stream", { headers: { cookie: session }, signal: controller.signal });
  expect(res.status).toBe(200);
  const body = res.body;
  if (body === null) throw new Error("missing SSE body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const queued: SseFrame[] = [];
  let finished = false;
  async function pumpOnce(): Promise<void> {
    const chunk = await reader.read();
    if (chunk.done) {
      finished = true;
      return;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    for (;;) {
      const idx = buffer.indexOf("\n\n");
      if (idx === -1) break;
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let kind = "";
      const dataLines: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) kind = line.slice("event:".length).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trim());
      }
      if (kind === "" || dataLines.length === 0) continue;
      const parsed: unknown = JSON.parse(dataLines.join("\n"));
      if (isRecord(parsed)) queued.push({ kind, data: parsed });
    }
  }
  return {
    async nextFrame(timeoutMs = 3000): Promise<SseFrame | null> {
      const deadline = Date.now() + timeoutMs;
      while (queued.length === 0 && !finished) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return null;
        const outcome = await Promise.race([
          pumpOnce().then(() => "pumped" as const),
          new Promise<"timeout">((resolveRace) => {
            setTimeout(() => {
              resolveRace("timeout");
            }, remaining);
          }),
        ]);
        if (outcome === "timeout") return null;
      }
      return queued.shift() ?? null;
    },
    async close(): Promise<void> {
      finished = true;
      controller.abort();
      await reader.cancel().catch(() => undefined);
    },
  };
}

async function waitForLetterStatus(
  entryKey: string,
  status: string,
  readRow: (key: string) => Record<string, unknown> | undefined,
): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (readRow(entryKey)?.["status"] === status) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error("letter " + entryKey + " did not reach " + status);
}

afterEach(async () => {
  await board.close();
  kitchenStore.close();
  chatStore.close();
  cardStore.close();
  identityStore.close();
  await rm(home, { recursive: true, force: true });
});

describe("waiter ping through the board", () => {
  it("board writes the Waiter ping through real routes", async () => {
    const session = await signIn("owner");
    const createRes = await fetch(board.url + "/v1/cards", {
      method: "POST",
      headers: { cookie: session, "content-type": "application/json" },
      body: JSON.stringify({ title: "Ping card" }),
    });
    expect(createRes.status).toBe(201);
    const created = await readJson(createRes);
    const cardId = stringProp(recordProp(created, "card"), "id");

    const postRes = await fetch(board.url + "/v1/cards/" + cardId + "/messages", {
      method: "POST",
      headers: { cookie: session, "content-type": "application/json" },
      body: JSON.stringify({ text: "@waiter can you look at this?", orderSlip: "test-post-slip" }),
    });
    expect(postRes.status).toBe(201);

    const deadline = Date.now() + 1000;
    let boardTriggers = kitchenStore.listTriggers({ source: "board" });
    while (boardTriggers.length === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      boardTriggers = kitchenStore.listTriggers({ source: "board" });
    }
    expect(boardTriggers).toHaveLength(1);
    expect(boardTriggers[0]?.actor).toBe("github:1");
    expect(boardTriggers[0]?.threads).toEqual(["board:" + cardId]);
    expect(chatStore.dueLetters(new Date(Date.now() + 60_000))).toHaveLength(0);
  });

  it("pending letter with a future retry deadline is delivered on board start without another wake", async () => {
    const boardPath = join(home, "board.db");
    const seedCards = new SqliteCardStore(boardPath);
    const seedChat = new SqliteChatStore(boardPath);
    let entryKey = "";
    try {
      const owner = userIdFromGithub(1);
      const { isCardId } = await import("../../cards/index.ts");
      const rawCard = "card-seeded-0002";
      if (!isCardId(rawCard)) throw new Error("bad card id");
      seedCards.createCard({
        id: rawCard,
        title: "Seeded future",
        column: "todo",
        ownerId: owner,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      const { isChatEntryId } = await import("../../chat/index.ts");
      const rawEntry = "entry-seeded-0002";
      if (!isChatEntryId(rawEntry)) throw new Error("bad entry id");
      const saved = seedChat.appendEntry({
        orderSlip: "test-slip-1",
        id: rawEntry,
        cardId: rawCard,
        replyToId: null,
        authorId: owner,
        authorLogin: "owner",
        text: "@waiter seeded future",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      entryKey = saved.id;
      seedChat.recordFailure(entryKey, 1, new Date(Date.now() + 250));
    } finally {
      seedChat.close();
      seedCards.close();
    }
    expect(entryKey).not.toBe("");
    expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(0);

    const reopenedChat = new SqliteChatStore(boardPath);
    try {
      const starter = new Deliverer({
        mailbox: reopenedChat,
        inbox: {
          insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
          hasTrigger: (key) => kitchenStore.hasEvent(key),
        },
        clock: systemClock,
        scheduler: systemScheduler,
        machine: "board-test-machine",
      });
      starter.wake();
      const deadline = Date.now() + 2000;
      let boardTriggers = kitchenStore.listTriggers({ source: "board" });
      while (boardTriggers.length === 0 && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 10);
        });
        boardTriggers = kitchenStore.listTriggers({ source: "board" });
      }
      expect(boardTriggers).toHaveLength(1);
      expect(reopenedChat.dueLetters(new Date(Date.now() + 60_000))).toHaveLength(0);
    } finally {
      reopenedChat.close();
    }
  });

  it("pending letter is delivered on board start", async () => {
    const boardPath = join(home, "board.db");
    const seedCards = new SqliteCardStore(boardPath);
    const seedChat = new SqliteChatStore(boardPath);
    try {
      const owner = userIdFromGithub(1);
      const { isCardId } = await import("../../cards/index.ts");
      const rawCard = "card-seeded-0001";
      if (!isCardId(rawCard)) throw new Error("bad card id");
      seedCards.createCard({
        id: rawCard,
        title: "Seeded",
        column: "todo",
        ownerId: owner,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      const { isChatEntryId } = await import("../../chat/index.ts");
      const rawEntry = "entry-seeded-0001";
      if (!isChatEntryId(rawEntry)) throw new Error("bad entry id");
      seedChat.appendEntry({
        orderSlip: "test-slip-2",
        id: rawEntry,
        cardId: rawCard,
        replyToId: null,
        authorId: owner,
        authorLogin: "owner",
        text: "@waiter seeded",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
    } finally {
      seedChat.close();
      seedCards.close();
    }
    expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(0);

    const reopenedChat = new SqliteChatStore(boardPath);
    try {
      const starter = new Deliverer({
        mailbox: reopenedChat,
        inbox: {
          insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
          hasTrigger: (key) => kitchenStore.hasEvent(key),
        },
        clock: systemClock,
        scheduler: systemScheduler,
        machine: "board-test-machine",
      });
      starter.wake();
      expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(1);
      expect(reopenedChat.dueLetters(new Date(Date.now() + 60_000))).toHaveLength(0);
    } finally {
      reopenedChat.close();
    }
  });

  function letterRow(entryKey: string): Record<string, unknown> | undefined {
    const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
    try {
      return db
        .prepare("SELECT entry_id, status, attempts, due_at FROM waiter_delivery WHERE entry_id = ?")
        .get(entryKey);
    } finally {
      db.close();
    }
  }

  function snapshot(): string {
    const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
    try {
      const letters = db
        .prepare("SELECT entry_id, status, attempts, due_at FROM waiter_delivery ORDER BY entry_id")
        .all();
      return JSON.stringify({ letters, triggers: kitchenStore.listTriggers({ source: "board" }).map((t) => t.id) });
    } finally {
      db.close();
    }
  }

  async function retry(
    session: string,
    cardKey: string,
    entryKey: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(board.url + "/v1/cards/" + cardKey + "/messages/" + entryKey + "/waiter-retry", {
      method: "POST",
      headers: { cookie: session },
    });
    return { status: res.status, body: await readJson(res) };
  }

  async function sharedCard(ownerSession: string, aliceSession: string): Promise<string> {
    const createRes = await fetch(board.url + "/v1/cards", {
      method: "POST",
      headers: { cookie: ownerSession, "content-type": "application/json" },
      body: JSON.stringify({ title: "Retry card" }),
    });
    expect(createRes.status).toBe(201);
    const cardId = stringProp(recordProp(await readJson(createRes), "card"), "id");
    const inviteRes = await fetch(board.url + "/v1/cards/" + cardId + "/invite", {
      method: "POST",
      headers: { cookie: ownerSession },
    });
    const token = stringProp(await readJson(inviteRes), "token");
    const redeemRes = await fetch(board.url + "/v1/invites/" + token + "/redeem", {
      method: "POST",
      headers: { cookie: aliceSession },
    });
    expect(redeemRes.status).toBe(200);
    return cardId;
  }

  async function appendDirect(cardIdRaw: string, entryRaw: string, waiter: boolean, slip: string): Promise<string> {
    const { isCardId } = await import("../../cards/index.ts");
    const { isChatEntryId } = await import("../../chat/index.ts");
    if (!isCardId(cardIdRaw) || !isChatEntryId(entryRaw)) throw new Error("bad direct ids");
    const saved = chatStore.appendEntry({
      orderSlip: slip,
      id: entryRaw,
      cardId: cardIdRaw,
      replyToId: null,
      authorId: userIdFromGithub(1),
      authorLogin: "owner",
      text: waiter ? "@waiter direct" : "hello",
      mentionsWaiter: waiter,
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    return saved.id;
  }

  it("retry re-queues the same letter", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const cardId = await sharedCard(ownerSession, aliceSession);
    const entryId = await appendDirect(cardId, "entry-retry-0001", true, "retry-slip-1");
    chatStore.markFailed(entryId);
    expect(letterRow(entryId)?.["status"]).toBe("failed");
    const res = await retry(aliceSession, cardId, entryId);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true, status: "sending" });
    const triggers = kitchenStore.listTriggers({ source: "board" });
    expect(triggers).toHaveLength(1);
    const { isCardId } = await import("../../cards/index.ts");
    if (!isCardId(cardId)) throw new Error("bad card id");
    expect(triggers[0]?.id).toBe(waiterPingId(cardId, entryId));
    expect(letterRow(entryId)?.["status"]).toBe("delivered");
    const again = await retry(aliceSession, cardId, entryId);
    expect(again.status).toBe(409);
    expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(1);
  });

  it("retry rejections leave the letter unchanged", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const bobSession = await signIn("bob");
    const cardId = await sharedCard(ownerSession, aliceSession);
    const postRes = await fetch(board.url + "/v1/cards/" + cardId + "/messages", {
      method: "POST",
      headers: { cookie: ownerSession, "content-type": "application/json" },
      body: JSON.stringify({ text: "@waiter delivered one", orderSlip: "retry-slip-2" }),
    });
    expect(postRes.status).toBe(201);
    const deliveredId = stringProp(recordProp(await readJson(postRes), "message"), "id");
    const pendingId = await appendDirect(cardId, "entry-retry-0002", true, "retry-slip-3");
    const plainId = await appendDirect(cardId, "entry-retry-0003", false, "retry-slip-4");
    const failedId = await appendDirect(cardId, "entry-retry-0004", true, "retry-slip-5");
    chatStore.markFailed(failedId);
    const archivedCardId = "card-retry-arch1";
    const { isCardId } = await import("../../cards/index.ts");
    if (!isCardId(archivedCardId)) throw new Error("bad archived card id");
    cardStore.createCard({
      id: archivedCardId,
      title: "Archived",
      column: "todo",
      ownerId: userIdFromGithub(1),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    });
    const archivedEntryId = await appendDirect(archivedCardId, "entry-retry-0005", true, "retry-slip-6");
    chatStore.markFailed(archivedEntryId);
    cardStore.archiveCard(archivedCardId, "2026-01-02T00:00:00.000Z");
    const cases: Array<{ session: string; card: string; entry: string; status: number }> = [
      { session: ownerSession, card: cardId, entry: deliveredId, status: 409 },
      { session: ownerSession, card: cardId, entry: pendingId, status: 409 },
      { session: ownerSession, card: cardId, entry: plainId, status: 409 },
      { session: ownerSession, card: cardId, entry: "entry-unknown-1", status: 409 },
      { session: bobSession, card: cardId, entry: failedId, status: 403 },
      { session: ownerSession, card: archivedCardId, entry: archivedEntryId, status: 404 },
    ];
    for (const c of cases) {
      const before = snapshot();
      const res = await retry(c.session, c.card, c.entry);
      expect(res.status).toBe(c.status);
      expect(snapshot()).toBe(before);
    }
    const getRes = await fetch(board.url + "/v1/cards/" + cardId + "/messages/" + failedId + "/waiter-retry", {
      headers: { cookie: ownerSession },
    });
    expect(getRes.status).toBe(405);
  });

  it("waiter-retry handles not_answered, double-click, and NotReady re-check", async () => {
    const owner = await signIn("owner");
    const alice = await signIn("alice");
    const card = await sharedCard(owner, alice);
    const ping = await appendDirect(card, "entry-retry-judge", true, "retry-judge-slip");
    const pending = await appendDirect(card, "entry-retry-send", true, "retry-send-slip");
    const letter = chatStore.dueLetters(systemClock.now()).find((item) => item.entryId === ping);
    if (letter === undefined) throw new Error("missing letter");
    kitchenStore.insertEvent(waiterPing(letter, "board-test-machine"));
    chatStore.markDelivered(letter.entryId, systemClock.now());
    expect(await retry(alice, card, ping)).toMatchObject({ status: 409 });
    expect(await retry(alice, card, pending)).toMatchObject({ status: 409 });

    let readiness: JudgeReadiness = { ready: false, reason: "not configured" };
    let checks = 0;
    let runDrain: (() => void) | undefined;
    let resolveRun: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => {
      resolveRun = resolve;
    });
    const router = new JudgeRouter({
      store: kitchenStore,
      runner: {
        check: () => {
          checks += 1;
          return Promise.resolve(readiness);
        },
        run: async ({ pingSeqs }) => {
          await waiting;
          return {
            ok: true,
            moves: pingSeqs.map((to) => ({ kind: "reply", to, text: "answer" })),
            tokens: null,
            sessionFile: null,
          };
        },
      },
      pingIdFor: (_card, entry) => waiterPingId(letter.cardId, entry),
      labels: {
        setAnswer: (cardKey, entry, answer, reason) => {
          chatStore.setAnswer(entry, answer, reason);
          const label = chatStore.waiterLabel(entry);
          if (label !== null)
            liveHub.broadcast(cardServiceRef.listMemberIds(letter.cardId), "waiter_status", {
              cardId: cardKey,
              entryId: entry,
              ...label,
            });
        },
      },
      replies: {
        post: (reply) => {
          if (!isChatEntryId(reply.id) || reply.replyToId === null || !isChatEntryId(reply.replyToId))
            throw new Error("bad waiter reply ids");
          chatStore.appendWaiterEntry({
            id: reply.id,
            cardId: letter.cardId,
            replyToId: reply.replyToId,
            text: reply.text,
            createdAt: fixedClock.now().toISOString(),
          });
          return "posted";
        },
      },
      cards: { isLive: () => true },
      chat: {
        lines: () =>
          chatStore.listEntriesAfter(letter.cardId, 0).map((entry) => ({
            entryId: entry.id,
            seq: entry.seq,
            authorLogin: entry.authorLogin,
            at: entry.createdAt,
            replyToId: entry.replyToId,
            text: entry.text,
          })),
      },
      owner: { login: () => "owner" },
      clock: fixedClock,
      scheduler: {
        sleep: (ms) =>
          new Promise((resolve) => {
            if (ms === 0) runDrain = resolve;
          }),
      },
      ids: new CountingIds(),
      guide: "Answer the ping.",
      caps: { maxParallel: 1, maxPerHour: 10, timeoutMs: 180_000 },
    });
    retryJudgePing = (cardKey, entry) => router.retry(cardKey, entry);
    const archived: string[] = [];
    onCardArchived = (cardKey) => archived.push(cardKey);
    await router.start();
    const rev = chatStore.waiterLabel(ping)?.rev ?? 0;
    const stream = await openSse(alice);
    try {
      readiness = { ready: true, model: "scripted", contextWindow: 1_000_000 };
      expect(await retry(alice, card, ping)).toEqual({ status: 202, body: { ok: true, status: "received" } });
      expect(kitchenStore.pingAnswers()).toEqual([]);
      expect(chatStore.listEntriesAfter(letter.cardId, 0)).toHaveLength(2);
      expect(await stream.nextFrame()).toEqual({
        kind: "waiter_status",
        data: {
          cardId: card,
          entryId: ping,
          status: "received",
          rev: rev + 1,
        },
      });
      expect(await retry(alice, card, ping)).toEqual({ status: 409, body: { ok: false, error: "not retryable" } });
      runDrain?.();
      expect((await stream.nextFrame())?.data["status"]).toBe("thinking");
      expect(checks).toBe(2);
      expect(await retry(alice, card, ping)).toMatchObject({ status: 409 });
      resolveRun?.();
      expect((await stream.nextFrame())?.data["status"]).toBe("replied");
      expect(await retry(alice, card, ping)).toMatchObject({ status: 409 });
      expect(kitchenStore.pingAnswers()).toMatchObject([{ entryId: ping, state: "judged" }]);
      expect(chatStore.listEntriesAfter(letter.cardId, 0).filter((entry) => entry.authorId === "waiter")).toHaveLength(
        1,
      );
      const archive = await fetch(board.url + "/v1/cards/" + card, { method: "DELETE", headers: { cookie: owner } });
      expect(archive.status).toBe(200);
      expect(archived).toEqual([card]);
    } finally {
      resolveRun?.();
      await router.stop();
      await stream.close();
    }
  });

  it("waiter_status frames reach current members only", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const bobSession = await signIn("bob");
    const cardId = await sharedCard(ownerSession, aliceSession);
    const aliceStream = await openSse(aliceSession);
    const bobStream = await openSse(bobSession);
    try {
      const receivedId = await appendDirect(cardId, "entry-status-001", true, "status-slip-1");
      deliverer.wake();
      const receivedFrame = await aliceStream.nextFrame();
      expect(receivedFrame).toEqual({
        kind: "waiter_status",
        data: { cardId, entryId: receivedId, status: "received", rev: 1 },
      });
      expect(await bobStream.nextFrame(200)).toBeNull();

      deliverer = makeTestDeliverer([0, 0, 0, 0]);
      const failedId = await appendDirect(cardId, "entry-status-002", true, "status-slip-2");
      const lockDb = new DatabaseSync(join(home, "kitchen.db"));
      lockDb.exec("BEGIN IMMEDIATE");
      try {
        deliverer.wake();
        await waitForLetterStatus(failedId, "failed", letterRow);
      } finally {
        lockDb.exec("ROLLBACK");
        lockDb.close();
      }
      const failedFrame = await aliceStream.nextFrame();
      expect(failedFrame).toEqual({
        kind: "waiter_status",
        data: { cardId, entryId: failedId, status: "not_delivered", rev: 6 },
      });
      expect(await bobStream.nextFrame(200)).toBeNull();

      const retryRes = await retry(aliceSession, cardId, failedId);
      expect(retryRes.status).toBe(202);
      const sendingFrame = await aliceStream.nextFrame();
      expect(sendingFrame).toEqual({
        kind: "waiter_status",
        data: { cardId, entryId: failedId, status: "sending", rev: 7 },
      });
      const recoveredFrame = await aliceStream.nextFrame();
      expect(recoveredFrame).toEqual({
        kind: "waiter_status",
        data: { cardId, entryId: failedId, status: "received", rev: 8 },
      });
      expect(letterRow(failedId)?.["status"]).toBe("delivered");
      expect(await bobStream.nextFrame(200)).toBeNull();

      const removeRes = await fetch(board.url + "/v1/cards/" + cardId + "/members/github:2", {
        method: "DELETE",
        headers: { cookie: ownerSession },
      });
      expect(removeRes.status).toBe(200);
      const removedFrame = await aliceStream.nextFrame();
      expect(removedFrame).toEqual({ kind: "card_removed", data: { cardId } });
      const afterRemovalId = await appendDirect(cardId, "entry-status-003", true, "status-slip-3");
      deliverer.wake();
      expect(letterRow(afterRemovalId)?.["status"]).toBe("delivered");
      expect(await aliceStream.nextFrame(300)).toBeNull();
      expect(await bobStream.nextFrame(200)).toBeNull();
    } finally {
      await aliceStream.close();
      await bobStream.close();
    }
  });
});
