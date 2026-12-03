import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, wireChatEntry } from "../../chat/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterLabelOf } from "../../waiter/index.ts";
import type { LetterStatus, WaiterLetter } from "../../waiter/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer } from "../index.ts";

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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tkitchen-label-wire-"));
  await writeFile(join(home, "index.html"), "<h1>board page</h1>\n");
  const boardPath = join(home, "board.db");
  identityStore = new SqliteIdentityStore(boardPath);
  cardStore = new SqliteCardStore(boardPath);
  chatStore = new SqliteChatStore(boardPath);
  kitchenStore = new KitchenStore(join(home, "kitchen.db"), { busyTimeoutMs: 0 });
  const identities = new IdentityService({
    store: identityStore,
    oauth: new FakeGitHub({ owner: { githubId: 1, login: "owner" } }),
    clock: fixedClock,
    ids: new CountingIds(),
    ownerId: userIdFromGithub(1),
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds() });
  cardServiceRef = cards;
  liveHub = new InMemoryLiveHub();
  let deliverer: Deliverer;
  deliverer = new Deliverer({
    mailbox: chatStore,
    inbox: {
      insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
      hasTrigger: (key) => kitchenStore.hasEvent(key),
    },
    clock: systemClock,
    scheduler: systemScheduler,
    machine: "board-test-machine",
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
    publishChatEntry: (entry) => {
      liveHub.broadcast(cards.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) });
    },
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

describe("waiter label on the wire", () => {
  it("POST, GET, message_created and waiter_status carry the label", async () => {
    const session = await signIn("owner");
    const createRes = await fetch(board.url + "/v1/cards", {
      method: "POST",
      headers: { cookie: session, "content-type": "application/json" },
      body: JSON.stringify({ title: "Label card" }),
    });
    expect(createRes.status).toBe(201);
    const cardId = stringProp(recordProp(await readJson(createRes), "card"), "id");

    const stream = await openSse(session);
    try {
      const postRes = await fetch(board.url + "/v1/cards/" + cardId + "/messages", {
        method: "POST",
        headers: { cookie: session, "content-type": "application/json" },
        body: JSON.stringify({ text: "@waiter can you look at this?", orderSlip: "label-wire-slip" }),
      });
      expect(postRes.status).toBe(201);
      const posted = recordProp(await readJson(postRes), "message");
      const entryId = stringProp(posted, "id");
      expect(recordProp(posted, "waiter")).toEqual({ status: "sending", rev: 0 });

      const createdFrame = await stream.nextFrame();
      expect(createdFrame?.kind).toBe("message_created");
      expect(recordProp(recordProp(createdFrame?.data ?? {}, "message"), "waiter")).toEqual({
        status: "sending",
        rev: 0,
      });

      const statusFrame = await stream.nextFrame();
      expect(statusFrame?.kind).toBe("waiter_status");
      expect(statusFrame?.data).toEqual({ cardId, entryId, status: "received", rev: 1 });

      const getRes = await fetch(board.url + "/v1/cards/" + cardId + "/messages?after=0", {
        headers: { cookie: session },
      });
      expect(getRes.status).toBe(200);
      const listed = (await readJson(getRes))["messages"];
      if (!Array.isArray(listed) || !isRecord(listed[0])) throw new Error("expected listed entry");
      expect(listed[0]["waiter"]).toEqual({ status: "received", rev: 1 });

      expect(chatStore.setAnswer(entryId, "not_answered", "waiter error")).toBe(2);
      const label = chatStore.waiterLabel(entryId);
      if (label === null) throw new Error("expected label");
      if (!isCardId(cardId)) throw new Error("bad card id");
      liveHub.broadcast(cardServiceRef.listMemberIds(cardId), "waiter_status", {
        cardId,
        entryId,
        status: label.status,
        ...(label.reason === undefined ? {} : { reason: label.reason }),
        rev: label.rev,
      });
      const answerFrame = await stream.nextFrame();
      expect(answerFrame?.kind).toBe("waiter_status");
      expect(answerFrame?.data).toEqual({
        cardId,
        entryId,
        status: "not_answered",
        reason: "waiter error",
        rev: 2,
      });
    } finally {
      await stream.close();
    }
  });
});
