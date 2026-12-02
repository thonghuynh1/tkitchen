// Adapted from modules/board-http/tests/waiter-ping.test.ts (HTTP/OAuth/SSE/store fixture).
import { FaultyKitchenInbox } from "../../../../sim/faults/kitchen-faults.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SqliteCardStore } from "../../../../modules/cards/adapters.ts";
import { CardService } from "../../../../modules/cards/index.ts";
import { SqliteChatStore } from "../../../../modules/chat/adapters.ts";
import { ChatService } from "../../../../modules/chat/index.ts";
import { SqliteIdentityStore } from "../../../../modules/identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../../../modules/identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../../../modules/identities/index.ts";
import { InMemoryLiveHub } from "../../../../modules/live/index.ts";
import { KitchenStore } from "../../../../modules/triggers/adapters.ts";
import { Deliverer, waiterPingId, waiterWireStatus } from "../../../../modules/waiter/index.ts";
import type { LetterStatus, WaiterLetter } from "../../../../modules/waiter/index.ts";
import { startBoardServer } from "../../../../modules/board-http/adapters.ts";
import type { BoardServer } from "../../../../modules/board-http/index.ts";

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
// Freeze retries so the crash probe can inspect the durable state before restart.
const systemScheduler = { sleep: (): Promise<void> => new Promise(() => {}) };

let home: string;
let identityStore: SqliteIdentityStore;
let cardStore: SqliteCardStore;
let chatStore: SqliteChatStore;
export let kitchenStore: KitchenStore;
let board: BoardServer;

interface SseFrame {
  raw: string;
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
export async function readJson(res: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await res.json();
  if (!isRecord(parsed)) throw new Error("expected json object");
  return parsed;
}
export function recordProp(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = obj[key];
  if (!isRecord(value)) throw new Error("expected object prop " + key);
  return value;
}
export function stringProp(obj: Record<string, unknown>, key: string): string {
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
    }),
    clock: fixedClock,
    ids: new CountingIds(),
    ownerId: userIdFromGithub(1),
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds() });
  const liveHub = new InMemoryLiveHub();
  faultyInbox = new FaultyKitchenInbox({
    insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
    hasTrigger: (key) => kitchenStore.hasEvent(key),
  });
  const deliverer = new Deliverer({
    mailbox: chatStore,
    inbox: faultyInbox,
    clock: systemClock,
    scheduler: systemScheduler,
    machine: "board-test-machine",
    onChange: (letter: WaiterLetter, status: LetterStatus) => {
      if (status !== "delivered" && status !== "failed") return;
      liveHub.broadcast(cards.listMemberIds(letter.cardId), "waiter_status", {
        cardId: letter.cardId,
        entryId: letter.entryId,
        status: waiterWireStatus(status),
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
  });
});

let faultyInbox: FaultyKitchenInbox;
export function crashAfterKitchenWrite(): FaultyKitchenInbox {
  faultyInbox.crashAfterInsert = true;
  return faultyInbox;
}

export async function openSse(session: string): Promise<SseClient> {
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
      if (isRecord(parsed)) queued.push({ kind, data: parsed, raw: block });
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

afterEach(async () => {
  await board.close();
  kitchenStore.close();
  chatStore.close();
  cardStore.close();
  identityStore.close();
  await rm(home, { recursive: true, force: true });
});

export async function createThread() {
  const cookie = await signIn("owner");
  const headers = { cookie, "content-type": "application/json" };
  const res = await fetch(board.url + "/v1/cards", {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Review probe" }),
  });
  expect(res.status).toBe(201);
  const cardId = stringProp(recordProp(await readJson(res), "card"), "id");
  const url = `${board.url}/v1/cards/${cardId}/messages`;
  const post = (body: unknown) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  return { cookie, post, url };
}

export function queryBoard(sql: string, ...args: string[]) {
  const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
}
