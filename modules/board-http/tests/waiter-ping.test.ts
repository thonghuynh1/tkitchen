import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService } from "../../chat/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterPingId } from "../../waiter/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer } from "../index.ts";

class FakeGitHub implements GitHubOAuthPort {
  constructor(private readonly profiles: Record<string, GitHubProfile>) {}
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
let deliverer: Deliverer;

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
  deliverer = new Deliverer({
    mailbox: chatStore,
    inbox: {
      insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
      hasTrigger: (key) => kitchenStore.hasEvent(key),
    },
    clock: systemClock,
    scheduler: systemScheduler,
    machine: "board-test-machine",
  });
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
    live: new InMemoryLiveHub(),
  });
});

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
});
