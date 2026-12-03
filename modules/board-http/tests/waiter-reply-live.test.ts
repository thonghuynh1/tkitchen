import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId, wireChatEntry } from "../../chat/index.ts";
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
  private counter = 0;
  next(): string {
    this.counter += 1;
    return "00000000-0000-4000-8000-" + String(this.counter).padStart(12, "0");
  }
}

const fixedClock = { now: (): Date => new Date(1_700_000_000_000) };

interface SseFrame {
  kind: string;
  data: Record<string, unknown>;
}

interface SseClient {
  nextFrame(): Promise<SseFrame | null>;
  close(): Promise<void>;
}

let home: string;
let identityStore: SqliteIdentityStore;
let cardStore: SqliteCardStore;
let chatStore: SqliteChatStore;
let chatService: ChatService;
let cardService: CardService;
let liveHub: InMemoryLiveHub;
let board: BoardServer;
let publishCalls: ChatEntry[];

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

  async function close(): Promise<void> {
    finished = true;
    controller.abort();
    await reader.cancel().catch(() => undefined);
  }

  return { nextFrame, close };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tkitchen-waiter-reply-live-"));
  await writeFile(join(home, "index.html"), "<h1>board page</h1>\n");
  const dbPath = join(home, "board.db");
  identityStore = new SqliteIdentityStore(dbPath);
  cardStore = new SqliteCardStore(dbPath);
  chatStore = new SqliteChatStore(dbPath);
  liveHub = new InMemoryLiveHub();
  publishCalls = [];
  const identities = new IdentityService({
    store: identityStore,
    oauth: new FakeGitHub({
      owner: { githubId: 1, login: "owner" },
      alice: { githubId: 2, login: "alice" },
      charlie: { githubId: 3, login: "charlie" },
    }),
    clock: fixedClock,
    ids: new CountingIds(),
    ownerId: userIdFromGithub(1),
  });
  cardService = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds() });
  chatService = new ChatService({ store: chatStore, cards: cardStore, clock: fixedClock, ids: new CountingIds() });
  const publishChatEntry = (entry: ChatEntry): void => {
    publishCalls.push(entry);
    liveHub.broadcast(cardService.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) });
  };
  board = await startBoardServer({
    port: 0,
    host: "127.0.0.1",
    webRoot: home,
    publicUrl: PUBLIC_URL,
    identities,
    cards: cardService,
    chat: chatService,
    live: liveHub,
    publishChatEntry,
  });
});

afterEach(async () => {
  await board.close();
  chatStore.close();
  cardStore.close();
  identityStore.close();
  await rm(home, { recursive: true, force: true });
});

describe("waiter reply live publishing", () => {
  it("publishChatEntry fans out user posts and waiter replies", async () => {
    const owner = await signIn("owner");
    const alice = await signIn("alice");
    const charlie = await signIn("charlie");
    const created = await readJson(
      await requestJson("/v1/cards", { method: "POST", session: owner, body: { title: "Live Card" } }),
    );
    const cardIdRaw = stringProp(recordProp(created, "card"), "id");
    if (!isCardId(cardIdRaw)) throw new Error("bad card id");
    const cardId: CardId = cardIdRaw;
    const invite = await readJson(
      await requestJson("/v1/cards/" + cardId + "/invite", { method: "POST", session: owner }),
    );
    const redeem = await requestJson("/v1/invites/" + stringProp(invite, "token") + "/redeem", {
      method: "POST",
      session: alice,
    });
    expect(redeem.status).toBe(200);

    const aliceStream = await openSse(alice);
    const charlieStream = await openSse(charlie);
    try {
      const post = await requestJson("/v1/cards/" + cardId + "/messages", {
        method: "POST",
        session: owner,
        body: { orderSlip: "test-slip-live-1", text: "a person post" },
      });
      expect(post.status).toBe(201);
      expect(publishCalls).toHaveLength(1);
      const userFrame = await aliceStream.nextFrame();
      expect(userFrame?.kind).toBe("message_created");
      expect(recordProp(userFrame!.data, "message")["text"]).toBe("a person post");

      const waiterId = "wr000000000000000000000000000010";
      if (!isChatEntryId(waiterId)) throw new Error("bad waiter entry id");
      const outcome = chatService.postWaiterEntry({ id: waiterId, cardId, replyToId: null, text: "waiter answer" });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(publishCalls).toHaveLength(1);
      const publishChatEntry = (entry: ChatEntry): void => {
        publishCalls.push(entry);
        liveHub.broadcast(cardService.listMemberIds(entry.cardId), "message_created", {
          message: wireChatEntry(entry),
        });
      };
      publishChatEntry(outcome.entry);
      expect(publishCalls).toHaveLength(2);

      const waiterFrame = await aliceStream.nextFrame();
      expect(waiterFrame?.kind).toBe("message_created");
      expect(recordProp(waiterFrame!.data, "message")["authorId"]).toBe("waiter");
      expect(recordProp(waiterFrame!.data, "message")["text"]).toBe("waiter answer");

      const charlieOutcome = await Promise.race([
        charlieStream.nextFrame().then((frame) => (frame === null ? "closed" : "frame")),
        new Promise<string>((resolveRace) => {
          setTimeout(() => {
            resolveRace("nothing");
          }, 300);
        }),
      ]);
      expect(charlieOutcome).toBe("nothing");
    } finally {
      await aliceStream.close();
      await charlieStream.close();
    }
  });
});
