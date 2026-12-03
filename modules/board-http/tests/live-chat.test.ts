import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, wireChatEntry } from "../../chat/index.ts";
import type { ChatEntry } from "../../chat/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer } from "../index.ts";

const PUBLIC_URL = "https://board.example.test";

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
  private counter: number;
  constructor(start = 0) {
    this.counter = start;
  }
  next(): string {
    this.counter += 1;
    return "00000000-0000-4000-8000-" + String(this.counter).padStart(12, "0");
  }
}

interface SseFrame {
  kind: string;
  data: Record<string, unknown>;
}

interface SseClient {
  nextFrame(): Promise<SseFrame | null>;
  drainUntilEnd(): Promise<SseFrame[]>;
  close(): Promise<void>;
}

class MutableClock {
  private currentMs = 1_700_000_000_000;

  now(): Date {
    return new Date(this.currentMs);
  }

  advance(ms: number): void {
    this.currentMs += ms;
  }

  reset(): void {
    this.currentMs = 1_700_000_000_000;
  }
}

const fixedClock = new MutableClock();

let home: string;
let identityStore: SqliteIdentityStore;
let cardStore: SqliteCardStore;
let chatStore: SqliteChatStore;
let liveHub: InMemoryLiveHub;
let board: BoardServer;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringProp(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string") throw new Error("expected string prop " + key);
  return value;
}

function recordProp(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = obj[key];
  if (!isRecord(value)) throw new Error("expected object prop " + key);
  return value;
}

function arrayProp(obj: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = obj[key];
  if (!Array.isArray(value)) throw new Error("expected array prop " + key);
  return value.map((item) => {
    if (!isRecord(item)) throw new Error("expected record array item");
    return item;
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await res.json();
  if (!isRecord(parsed)) throw new Error("expected json object");
  return parsed;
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

function requestJson(
  path: string,
  options: { method?: string; session?: string; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.session !== undefined) headers["cookie"] = options.session;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return fetch(board.url + path, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? null : JSON.stringify(options.body),
  });
}

function parseBlock(block: string): SseFrame | null {
  let kind = "";
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":") || line === "") continue;
    if (line.startsWith("event:")) kind = line.slice("event:".length).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trim());
  }
  if (kind === "" || dataLines.length === 0) return null;
  const parsed: unknown = JSON.parse(dataLines.join("\n"));
  if (!isRecord(parsed)) throw new Error("expected object SSE data");
  return { kind, data: parsed };
}

async function openSse(session: string): Promise<SseClient> {
  const controller = new AbortController();
  const res = await fetch(board.url + "/v1/stream", {
    headers: { cookie: session },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const body = res.body;
  if (body === null) throw new Error("missing SSE body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const queued: SseFrame[] = [];
  let finished = false;

  async function nextFrame(): Promise<SseFrame | null> {
    while (queued.length === 0 && !finished) {
      const chunk = await reader.read();
      if (chunk.done) {
        finished = true;
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      for (;;) {
        const idx = buffer.indexOf("\n\n");
        if (idx === -1) break;
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const frame = parseBlock(block);
        if (frame !== null) queued.push(frame);
      }
    }
    return queued.shift() ?? null;
  }

  async function drainUntilEnd(): Promise<SseFrame[]> {
    const frames: SseFrame[] = [];
    for (;;) {
      const frame = await nextFrame();
      if (frame === null) break;
      frames.push(frame);
    }
    return frames;
  }

  async function close(): Promise<void> {
    finished = true;
    controller.abort();
    await reader.cancel().catch(() => undefined);
  }

  return { nextFrame, drainUntilEnd, close };
}

async function startStack(
  dbPath: string,
  idStart = 0,
  ownerGithubNum = 1,
  sessionTtlMs?: number,
  identityClock?: { now(): Date },
): Promise<void> {
  fixedClock.reset();
  identityStore = new SqliteIdentityStore(dbPath);
  cardStore = new SqliteCardStore(dbPath);
  chatStore = new SqliteChatStore(dbPath);
  liveHub = new InMemoryLiveHub();
  const identities = new IdentityService({
    store: identityStore,
    oauth: new FakeGitHub({
      owner: { githubId: 1, login: "owner" },
      alice: { githubId: 2, login: "alice" },
      charlie: { githubId: 3, login: "charlie" },
      bob: { githubId: 4, login: "bob" },
    }),
    clock: identityClock ?? fixedClock,
    ids: new CountingIds(idStart),
    ownerId: userIdFromGithub(ownerGithubNum),
    ...(sessionTtlMs === undefined ? {} : { sessionTtlMs }),
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds(idStart) });
  const chat = new ChatService({
    store: chatStore,
    cards: cardStore,
    clock: fixedClock,
    ids: new CountingIds(idStart),
  });
  const publishChatEntry = (entry: ChatEntry): void => {
    liveHub.broadcast(cards.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) });
  };
  board = await startBoardServer({
    port: 0,
    host: "127.0.0.1",
    webRoot: home,
    publicUrl: PUBLIC_URL,
    identities,
    cards,
    chat,
    live: liveHub,
    publishChatEntry,
  });
}

async function createSharedCard(
  ownerSession: string,
  memberSessions: string[],
): Promise<{ cardId: string; inviteToken: string }> {
  const created = await readJson(
    await requestJson("/v1/cards", { method: "POST", session: ownerSession, body: { title: "Live Card" } }),
  );
  const cardId = stringProp(recordProp(created, "card"), "id");
  const invite = await readJson(
    await requestJson("/v1/cards/" + cardId + "/invite", { method: "POST", session: ownerSession }),
  );
  const inviteToken = stringProp(invite, "token");
  for (const session of memberSessions) {
    const redeem = await requestJson("/v1/invites/" + inviteToken + "/redeem", { method: "POST", session });
    expect(redeem.status).toBe(200);
  }
  return { cardId, inviteToken };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tkitchen-board-live-chat-"));
  await writeFile(join(home, "index.html"), "<h1>board page</h1>\n");
  await startStack(join(home, "board.db"));
});

afterEach(async () => {
  await board.close();
  chatStore.close();
  cardStore.close();
  identityStore.close();
  await rm(home, { recursive: true, force: true });
});

function chatCounts(): unknown[] {
  const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try {
    return [
      db.prepare("SELECT count(*) AS total FROM messages").get()?.["total"],
      db.prepare("SELECT count(*) AS total FROM waiter_delivery").get()?.["total"],
    ];
  } finally {
    db.close();
  }
}

describe("board live chat and SSE", () => {
  it("same Order slip returns the saved entry without a second row, letter, or frame", async () => {
    const owner = await signIn("owner");
    const alice = await signIn("alice");
    const { cardId } = await createSharedCard(owner, [alice]);
    const streams = [await openSse(owner), await openSse(alice)];
    try {
      const path = "/v1/cards/" + cardId + "/messages";
      const orderSlip = "abcdefgh";
      const first = await requestJson(path, {
        method: "POST",
        session: owner,
        body: { text: "@waiter original", orderSlip },
      });
      expect(first.status).toBe(201);
      const firstBody = await readJson(first);
      expect(recordProp(firstBody, "message")).not.toHaveProperty("orderSlip");
      const repeat = await requestJson(path, {
        method: "POST",
        session: owner,
        body: { text: "@waiter different", parentId: "bad", orderSlip },
      });
      expect(repeat.status).toBe(200);
      expect(await readJson(repeat)).toEqual(firstBody);
      expect(chatCounts()).toEqual([1, 1]);

      const moved = await requestJson("/v1/cards/" + cardId + "/column", {
        method: "PATCH",
        session: owner,
        body: { column: "doing" },
      });
      expect(moved.status).toBe(200);
      for (const stream of streams) {
        expect(await stream.nextFrame()).toEqual({ kind: "message_created", data: { message: firstBody["message"] } });
        expect((await stream.nextFrame())?.kind).toBe("card_moved");
      }
    } finally {
      await Promise.all(streams.map((stream) => stream.close()));
    }
  });

  it("orderSlip is required and validated", async () => {
    const owner = await signIn("owner");
    const bob = await signIn("bob");
    const { cardId } = await createSharedCard(owner, []);
    const cardPath = "/v1/cards/" + cardId;
    function post(session: string, slip: unknown): Promise<Response> {
      return requestJson(cardPath + "/messages", {
        method: "POST",
        session,
        body: { text: "@waiter hello", orderSlip: slip },
      });
    }
    for (const slip of [undefined, 12345678, "short", "bad slip!", "a".repeat(65)]) {
      const response = await post(owner, slip);
      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({ ok: false, error: "invalid orderSlip" });
      expect(chatCounts()).toEqual([0, 0]);
    }
    expect((await post(bob, "short")).status).toBe(403);
    expect((await requestJson(cardPath, { method: "DELETE", session: owner })).ok).toBe(true);
    expect((await post(owner, "short")).status).toBe(404);
    expect(chatCounts()).toEqual([0, 0]);
  });

  it("chat entries carry waiter status", async () => {
    const owner = await signIn("owner");
    const { cardId } = await createSharedCard(owner, []);
    const postRes = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: owner,
      body: { orderSlip: "test-slip-waiter-status", text: "@waiter can you look at this?" },
    });
    expect(postRes.status).toBe(201);
    const posted = recordProp(await readJson(postRes), "message");
    expect(recordProp(posted, "waiter")).toEqual({ status: "sending", rev: 0 });
    const entryId = stringProp(posted, "id");
    const plainRes = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: owner,
      body: { orderSlip: "test-slip-waiter-plain", text: "plain note" },
    });
    expect(plainRes.status).toBe(201);
    expect(recordProp(await readJson(plainRes), "message")["waiter"]).toBeNull();
    chatStore.markDelivered(entryId, new Date());
    const listRes = await requestJson("/v1/cards/" + cardId + "/messages?after=0", { session: owner });
    expect(listRes.status).toBe(200);
    const listed = arrayProp(await readJson(listRes), "messages");
    expect(listed).toHaveLength(2);
    expect(recordProp(listed[0]!, "waiter")).toEqual({ status: "received", rev: 1 });
    expect(listed[1]?.["waiter"]).toBeNull();
  });

  it("session expiry closes the board SSE stream without waiting for the next keepalive", async () => {
    await board.close();
    chatStore.close();
    cardStore.close();
    identityStore.close();
    await startStack(join(home, "board.db"), 0, 1, 1000);
    const session = await signIn("alice");
    const stream = await openSse(session);
    try {
      fixedClock.advance(1001);
      const me = await requestJson("/v1/me", { session });
      expect(me.status).toBe(401);
      const end = await Promise.race([
        stream.nextFrame().then((frame) => (frame === null ? "closed" : "frame")),
        new Promise<string>((resolveRace) => {
          setTimeout(() => {
            resolveRace("still open");
          }, 300);
        }),
      ]);
      expect(end).toBe("closed");
      expect(liveHub.connectionCount()).toBe(0);
    } finally {
      await stream.close();
    }
  });

  it("streams live messages over SSE and catches up missed messages after disconnect", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const bobSession = await signIn("bob");
    const { cardId } = await createSharedCard(ownerSession, [aliceSession]);

    const aliceStream = await openSse(aliceSession);
    const bobStream = await openSse(bobSession);

    const post1 = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-1", text: "first live note" },
    });
    expect(post1.status).toBe(201);
    const post1Body = await readJson(post1);
    const firstWire = recordProp(post1Body, "message");
    expect(firstWire["seq"]).toBe(1);
    expect(firstWire["parentId"]).toBeNull();

    const frame1 = await aliceStream.nextFrame();
    expect(frame1).not.toBeNull();
    expect(frame1?.kind).toBe("message_created");
    expect(recordProp(frame1!.data, "message")["seq"]).toBe(1);
    expect(recordProp(frame1!.data, "message")["text"]).toBe("first live note");

    await aliceStream.close();

    const post2 = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-2", text: "second while disconnected", parentId: stringProp(firstWire, "id") },
    });
    expect(post2.status).toBe(201);
    const post2Body = await readJson(post2);
    expect(recordProp(post2Body, "message")["seq"]).toBe(2);
    expect(recordProp(post2Body, "message")["parentId"]).toBe(stringProp(firstWire, "id"));

    const catchUpRes = await requestJson("/v1/cards/" + cardId + "/messages?after=1", { session: aliceSession });
    expect(catchUpRes.status).toBe(200);
    const catchUpBody = await readJson(catchUpRes);
    const missed = arrayProp(catchUpBody, "messages");
    expect(missed).toHaveLength(1);
    expect(missed[0]?.["seq"]).toBe(2);
    expect(missed[0]?.["text"]).toBe("second while disconnected");

    const bobGet = await requestJson("/v1/cards/" + cardId + "/messages?after=0", { session: bobSession });
    expect(bobGet.status).toBe(403);
    const bobPost = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: bobSession,
      body: { orderSlip: "test-slip-3", text: "bob should fail" },
    });
    expect(bobPost.status).toBe(403);

    await bobStream.close();
  });

  it("an idle SSE stream closes at the session expiry deadline without any request", async () => {
    await board.close();
    chatStore.close();
    cardStore.close();
    identityStore.close();
    await startStack(join(home, "board.db"), 0, 1, 1000, { now: (): Date => new Date() });
    const session = await signIn("alice");
    const stream = await openSse(session);
    try {
      const end = await Promise.race([
        stream.nextFrame().then((frame) => (frame === null ? "closed" : "frame")),
        new Promise<string>((resolveRace) => {
          setTimeout(() => {
            resolveRace("still open");
          }, 1500);
        }),
      ]);
      expect(end).toBe("closed");
      expect(liveHub.connectionCount()).toBe(0);
    } finally {
      await stream.close();
    }
  });

  it("removal, close-sharing, and archive immediately end SSE streams and prevent post-removal leaks", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const charlieSession = await signIn("charlie");

    const card1 = await createSharedCard(ownerSession, [aliceSession, charlieSession]);
    const aliceStream1 = await openSse(aliceSession);
    const charlieStream1 = await openSse(charlieSession);

    const removeRes = await requestJson("/v1/cards/" + card1.cardId + "/members/github:2", {
      method: "DELETE",
      session: ownerSession,
    });
    expect(removeRes.status).toBe(200);

    const postAfterRemove = await requestJson("/v1/cards/" + card1.cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-4", text: "secret after removal" },
    });
    expect(postAfterRemove.status).toBe(201);

    const aliceFrames1 = await aliceStream1.drainUntilEnd();
    expect(aliceFrames1).toEqual([{ kind: "card_removed", data: { cardId: card1.cardId } }]);
    const charlieFrame1 = await charlieStream1.nextFrame();
    expect(charlieFrame1?.kind).toBe("message_created");
    expect(recordProp(charlieFrame1!.data, "message")["text"]).toBe("secret after removal");

    expect(
      (await requestJson("/v1/cards/" + card1.cardId + "/messages?after=0", { session: aliceSession })).status,
    ).toBe(403);
    expect(
      (
        await requestJson("/v1/cards/" + card1.cardId + "/messages", {
          method: "POST",
          session: aliceSession,
          body: { orderSlip: "test-slip-5", text: "denied" },
        })
      ).status,
    ).toBe(403);

    const closeSharingRes = await requestJson("/v1/cards/" + card1.cardId + "/close-sharing", {
      method: "POST",
      session: ownerSession,
    });
    expect(closeSharingRes.status).toBe(200);

    await requestJson("/v1/cards/" + card1.cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-6", text: "secret after close sharing" },
    });

    const charlieFrames1 = await charlieStream1.drainUntilEnd();
    expect(charlieFrames1).toEqual([{ kind: "card_removed", data: { cardId: card1.cardId } }]);
    expect(
      (await requestJson("/v1/cards/" + card1.cardId + "/messages?after=0", { session: charlieSession })).status,
    ).toBe(403);

    const card2 = await createSharedCard(ownerSession, [aliceSession]);
    const aliceStream2 = await openSse(aliceSession);

    const archiveRes = await requestJson("/v1/cards/" + card2.cardId, {
      method: "DELETE",
      session: ownerSession,
    });
    expect(archiveRes.status).toBe(200);

    const aliceFrames2 = await aliceStream2.drainUntilEnd();
    expect(aliceFrames2).toEqual([{ kind: "card_removed", data: { cardId: card2.cardId } }]);
    expect(
      (await requestJson("/v1/cards/" + card2.cardId + "/messages?after=0", { session: aliceSession })).status,
    ).toBe(404);
    expect(
      (await requestJson("/v1/cards/" + card2.cardId + "/messages?after=0", { session: ownerSession })).status,
    ).toBe(404);
  });

  it("persists messages across restart and writes nothing to kitchen.db", async () => {
    const ownerSession = await signIn("owner");
    const { cardId } = await createSharedCard(ownerSession, []);

    const postRes = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-7", text: "hey @Waiter, persist this" },
    });
    expect(postRes.status).toBe(201);
    const posted = recordProp(await readJson(postRes), "message");
    expect(posted["mentionsWaiter"]).toBe(true);
    expect(posted["seq"]).toBe(1);

    await board.close();
    chatStore.close();
    cardStore.close();
    identityStore.close();

    await startStack(join(home, "board.db"), 100);

    const listRes = await requestJson("/v1/cards/" + cardId + "/messages", { session: ownerSession });
    expect(listRes.status).toBe(200);
    const listed = arrayProp(await readJson(listRes), "messages");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.["text"]).toBe("hey @Waiter, persist this");
    expect(listed[0]?.["mentionsWaiter"]).toBe(true);
    expect(listed[0]?.["seq"]).toBe(1);

    expect(existsSync(join(home, "board.db"))).toBe(true);
    expect(existsSync(join(home, "kitchen.db"))).toBe(false);
  });

  it("pushes card_created and card_moved over SSE and enforces auth and validation", async () => {
    const ownerSession = await signIn("owner");
    const ownerStream = await openSse(ownerSession);

    const created = await readJson(
      await requestJson("/v1/cards", { method: "POST", session: ownerSession, body: { title: "Move Me" } }),
    );
    const cardId = stringProp(recordProp(created, "card"), "id");

    const createdFrame = await ownerStream.nextFrame();
    expect(createdFrame?.kind).toBe("card_created");
    expect(recordProp(createdFrame!.data, "card")["id"]).toBe(cardId);

    const moveRes = await requestJson("/v1/cards/" + cardId + "/column", {
      method: "PATCH",
      session: ownerSession,
      body: { column: "doing" },
    });
    expect(moveRes.status).toBe(200);

    const movedFrame = await ownerStream.nextFrame();
    expect(movedFrame).toEqual({ kind: "card_moved", data: { cardId, column: "doing" } });

    expect((await requestJson("/v1/stream")).status).toBe(401);
    expect((await requestJson("/v1/stream", { method: "POST", session: ownerSession })).status).toBe(405);
    expect((await requestJson("/v1/cards/" + cardId + "/messages?after=-1", { session: ownerSession })).status).toBe(
      400,
    );
    expect(
      (
        await requestJson("/v1/cards/" + cardId + "/messages", {
          method: "POST",
          session: ownerSession,
          body: { orderSlip: "test-slip-8", text: "   " },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await requestJson("/v1/cards/" + cardId + "/messages", {
          method: "POST",
          session: ownerSession,
          body: { orderSlip: "test-slip-9", text: "bad ref", parentId: "00000000-0000-4000-8000-999999999999" },
        })
      ).status,
    ).toBe(400);

    await ownerStream.close();
  });

  it("allows a replacement host owner without membership to read and post chat while keeping SSE member-only and archived 404", async () => {
    const ownerSession = await signIn("owner");
    const aliceSession = await signIn("alice");
    const { cardId } = await createSharedCard(ownerSession, [aliceSession]);

    const initialPost = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: ownerSession,
      body: { orderSlip: "test-slip-10", text: "before handover" },
    });
    expect(initialPost.status).toBe(201);

    await board.close();
    chatStore.close();
    cardStore.close();
    identityStore.close();

    await startStack(join(home, "board.db"), 200, 4);

    const bobAsOwnerSession = await signIn("bob");
    const charlieNonMemberSession = await signIn("charlie");
    const ownerStream = await openSse(ownerSession);
    const bobStream = await openSse(bobAsOwnerSession);

    const bobGet = await requestJson("/v1/cards/" + cardId + "/messages?after=0", { session: bobAsOwnerSession });
    expect(bobGet.status).toBe(200);
    const beforeRows = arrayProp(await readJson(bobGet), "messages");
    expect(beforeRows).toHaveLength(1);
    expect(beforeRows[0]?.["text"]).toBe("before handover");

    const bobPost = await requestJson("/v1/cards/" + cardId + "/messages", {
      method: "POST",
      session: bobAsOwnerSession,
      body: { orderSlip: "test-slip-11", text: "from replacement owner" },
    });
    expect(bobPost.status).toBe(201);
    const bobPosted = recordProp(await readJson(bobPost), "message");
    expect(bobPosted["seq"]).toBe(2);
    expect(bobPosted["authorId"]).toBe("github:4");

    const memberFrame = await ownerStream.nextFrame();
    expect(memberFrame?.kind).toBe("message_created");
    expect(recordProp(memberFrame!.data, "message")["text"]).toBe("from replacement owner");

    expect(
      (await requestJson("/v1/cards/" + cardId + "/messages?after=0", { session: charlieNonMemberSession })).status,
    ).toBe(403);
    expect(
      (
        await requestJson("/v1/cards/" + cardId + "/messages", {
          method: "POST",
          session: charlieNonMemberSession,
          body: { orderSlip: "test-slip-12", text: "stranger blocked" },
        })
      ).status,
    ).toBe(403);

    const archiveRes = await requestJson("/v1/cards/" + cardId, { method: "DELETE", session: bobAsOwnerSession });
    expect(archiveRes.status).toBe(200);

    const bobArchivedFrame = await bobStream.nextFrame();
    expect(bobArchivedFrame).toEqual({ kind: "card_removed", data: { cardId } });

    expect(
      (await requestJson("/v1/cards/" + cardId + "/messages?after=0", { session: bobAsOwnerSession })).status,
    ).toBe(404);
    expect(
      (
        await requestJson("/v1/cards/" + cardId + "/messages", {
          method: "POST",
          session: bobAsOwnerSession,
          body: { orderSlip: "test-slip-13", text: "archived blocked" },
        })
      ).status,
    ).toBe(404);

    await ownerStream.close();
    await bobStream.close();
  });
});
