import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/cards/adapters.ts";
import { CardService } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/cards/index.ts";
import { SqliteChatStore } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/chat/adapters.ts";
import { ChatService } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/chat/index.ts";
import { SqliteIdentityStore } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/identities/index.ts";
import { InMemoryLiveHub } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/live/index.ts";
import { startBoardServer } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/board-http/adapters.ts";
import type { BoardServer } from "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/modules/board-http/index.ts";

const PUBLIC_URL = "https://board.example.test";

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

const fixedClock = { now: (): Date => new Date() };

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

async function startStack(dbPath: string, idStart = 0, ownerGithubNum = 1): Promise<void> {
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
    clock: fixedClock,
    ids: new CountingIds(idStart),
    ownerId: userIdFromGithub(ownerGithubNum), sessionTtlMs: 1600,
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds(idStart) });
  const chat = new ChatService({
    store: chatStore,
    cards: cardStore,
    clock: fixedClock,
    ids: new CountingIds(idStart),
  });
  board = await startBoardServer({
    port: 0,
    host: "127.0.0.1",
    webRoot: home,
    publicUrl: PUBLIC_URL,
    identities,
    cards,
    chat,
    live: liveHub,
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

it("expiry closes both streams on an old session but leaves the same user's newer session open", async () => {
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const oldSession = await signIn("alice");
  const older1 = await openSse(oldSession);
  const older2 = await openSse(oldSession);
  try {
    await delay(700);
    const newSession = await signIn("alice");
    expect(newSession).not.toBe(oldSession);
    const newer = await openSse(newSession);
    try {
      expect(liveHub.connectionCount()).toBe(3);
      const next = await Promise.race([
        Promise.all([older1.nextFrame(), older2.nextFrame()]),
        delay(1200).then(() => "old streams did not close"),
      ]);
      const handlesAfterExpiry = liveHub.connectionCount();
      const newStatus = (await requestJson("/v1/me", { session: newSession })).status;
      const oldStatus = (await requestJson("/v1/me", { session: oldSession })).status;
      console.log(JSON.stringify({ oldStreams: next, handlesAfterExpiry, oldStatus, newStatus }));
      expect(next).toEqual([null, null]);
      expect(handlesAfterExpiry).toBe(1);
      expect(oldStatus).toBe(401);
      expect(newStatus).toBe(200);
    } finally {
      await newer.close();
    }
  } finally {
    await older1.close();
    await older2.close();
  }
});

