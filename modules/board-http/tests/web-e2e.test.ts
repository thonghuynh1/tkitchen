import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId, wireChatEntry } from "../../chat/index.ts";
import type { ChatEntry } from "../../chat/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterLabelOf } from "../../waiter/index.ts";
import type { LetterStatus, WaiterLetter } from "../../waiter/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer } from "../index.ts";

type CdpSessionId = string & { readonly cdpSessionIdBrand: "CdpSessionId" };
type CdpContextId = string & { readonly cdpContextIdBrand: "CdpContextId" };

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const WEB_ROOT = resolve(REPO_ROOT, "dist", "web");

class QueueOAuthPort implements GitHubOAuthPort {
  private nextCode = "owner";

  constructor(private readonly profiles: Record<string, GitHubProfile>) {}

  setNextLogin(code: string): void {
    this.nextCode = code;
  }

  authorizeUrl(input: { state: string; redirectUri: string }): string {
    const params = new URLSearchParams({ code: this.nextCode, state: input.state });
    return input.redirectUri + "?" + params.toString();
  }

  exchangeCode(input: { code: string }): Promise<GitHubProfile> {
    const profile = this.profiles[input.code];
    return profile === undefined ? Promise.reject(new Error("unknown code")) : Promise.resolve(profile);
  }
}

class CountingIds {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return "00000000-0000-4000-8000-" + String(this.counter).padStart(12, "0");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findPlaywrightChromium(): string | null {
  const localAppData = process.env["LOCALAPPDATA"];
  const bases = [
    ...(localAppData !== undefined ? [join(localAppData, "ms-playwright")] : []),
    ...(process.env["HOME"] !== undefined ? [join(process.env["HOME"], ".cache", "ms-playwright")] : []),
  ];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    const dirs = readdirSync(base)
      .filter((name) => name.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates = [
        join(base, dir, "chrome-win64", "chrome.exe"),
        join(base, dir, "chrome-win", "chrome.exe"),
        join(base, dir, "chrome-linux", "chrome"),
        join(base, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function findBrowserExecutable(): string {
  const fromEnv = process.env["CHROME_PATH"];
  if (fromEnv !== undefined && existsSync(fromEnv)) return fromEnv;
  const pw = findPlaywrightChromium();
  if (pw !== null) return pw;
  const fallbacks = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ];
  for (const candidate of fallbacks) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("No Chromium or Edge executable found for headless browser E2E test");
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

class CdpClient {
  private nextCommand = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (rawEvt) => {
      if (typeof rawEvt.data !== "string") return;
      const parsed: unknown = JSON.parse(rawEvt.data);
      if (!isRecord(parsed)) return;
      const commandId = parsed["id"];
      if (typeof commandId !== "number") return;
      const entry = this.pending.get(commandId);
      if (entry === undefined) return;
      this.pending.delete(commandId);
      const errObj = parsed["error"];
      if (isRecord(errObj)) {
        entry.reject(new Error(String(errObj["message"] ?? "CDP error")));
        return;
      }
      const payload = parsed["result"];
      entry.resolve(isRecord(payload) ? payload : {});
    });
  }

  send(method: string, params: Record<string, unknown> = {}, session?: CdpSessionId): Promise<Record<string, unknown>> {
    this.nextCommand += 1;
    const commandId = this.nextCommand;
    const body: Record<string, unknown> = { id: commandId, method, params };
    if (session !== undefined) body["sessionId"] = session;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(commandId, { resolve: resolveCmd, reject: rejectCmd });
      this.socket.send(JSON.stringify(body));
    });
  }

  close(): void {
    this.socket.close();
  }
}

class BrowserPage {
  constructor(
    private readonly client: CdpClient,
    private readonly session: CdpSessionId,
    readonly context: CdpContextId,
  ) {}

  async navigate(url: string): Promise<void> {
    await this.client.send("Page.navigate", { url }, this.session);
  }

  async evaluate(expression: string): Promise<unknown> {
    const reply = await this.client.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      this.session,
    );
    const exception = reply["exceptionDetails"];
    if (isRecord(exception)) {
      throw new Error("Page evaluation failed: " + JSON.stringify(exception));
    }
    const inner = reply["result"];
    return isRecord(inner) ? inner["value"] : undefined;
  }

  async waitFor(expression: string, timeoutMs = 8000): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    let lastValue: unknown = undefined;
    while (Date.now() < deadline) {
      try {
        lastValue = await this.evaluate(expression);
        if (Boolean(lastValue)) return lastValue;
      } catch {
        lastValue = undefined;
      }
      await sleep(50);
    }
    const bodyText = await this.evaluate("document.body ? document.body.innerText : ''").catch(() => "");
    throw new Error(
      "Timed out waiting for: " + expression + " (last=" + String(lastValue) + ", body=" + String(bodyText) + ")",
    );
  }

  async waitForText(text: string, timeoutMs = 8000): Promise<void> {
    await this.waitFor("(document.body?.innerText ?? '').includes(" + JSON.stringify(text) + ")", timeoutMs);
  }

  async waitForNoText(text: string, timeoutMs = 8000): Promise<void> {
    await this.waitFor(
      "Boolean(document.body) && !document.body.innerText.includes(" + JSON.stringify(text) + ")",
      timeoutMs,
    );
  }

  async clickSelector(selector: string): Promise<void> {
    await this.waitFor("document.querySelector(" + JSON.stringify(selector) + ") !== null");
    const clicked = await this.evaluate(
      "(() => { const el = document.querySelector(" +
        JSON.stringify(selector) +
        "); if (!el) return false; el.click(); return true; })()",
    );
    expect(clicked).toBe(true);
  }

  async clickButtonByText(label: string): Promise<void> {
    const expr =
      "(() => { const el = [...document.querySelectorAll('button, a')].find((node) => node.textContent && node.textContent.trim() === " +
      JSON.stringify(label) +
      "); if (!el) return false; el.click(); return true; })()";
    await this.waitFor(expr);
  }

  async focusAndType(selector: string, text: string): Promise<void> {
    await this.waitFor("document.querySelector(" + JSON.stringify(selector) + ") !== null");
    const focused = await this.evaluate(
      "(() => { const el = document.querySelector(" +
        JSON.stringify(selector) +
        "); if (!el) return false; el.focus(); return true; })()",
    );
    expect(focused).toBe(true);
    await this.client.send("Input.insertText", { text }, this.session);
  }

  async pressKey(key: string): Promise<void> {
    const codeMap: Record<string, { code: string; keyCode: number }> = {
      Enter: { code: "Enter", keyCode: 13 },
      Tab: { code: "Tab", keyCode: 9 },
      Escape: { code: "Escape", keyCode: 27 },
    };
    const spec = codeMap[key] ?? { code: key, keyCode: 0 };
    await this.client.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyDown",
        key,
        code: spec.code,
        windowsVirtualKeyCode: spec.keyCode,
        nativeVirtualKeyCode: spec.keyCode,
      },
      this.session,
    );
    await this.client.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyUp",
        key,
        code: spec.code,
        windowsVirtualKeyCode: spec.keyCode,
        nativeVirtualKeyCode: spec.keyCode,
      },
      this.session,
    );
  }
}

interface HeadlessBrowser {
  newPage(): Promise<BrowserPage>;
  close(): Promise<void>;
}

function isCdpSessionId(value: unknown): value is CdpSessionId {
  return typeof value === "string" && value.length > 0;
}

function isCdpContextId(value: unknown): value is CdpContextId {
  return typeof value === "string" && value.length > 0;
}

async function launchHeadlessBrowser(): Promise<HeadlessBrowser> {
  const userDataDir = await mkdtemp(join(tmpdir(), "tkitchen-cdp-profile-"));
  const executable = findBrowserExecutable();
  const proc: ChildProcess = spawn(
    executable,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + userDataDir,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const wsUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    let stderrText = "";
    const timer = setTimeout(() => {
      rejectUrl(new Error("Timed out waiting for headless browser DevTools URL: " + stderrText));
    }, 60_000);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      rejectUrl(new Error("Headless browser exited early with code " + String(code) + ": " + stderrText));
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
      const matched = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrText);
      if (matched?.[1] !== undefined) {
        clearTimeout(timer);
        resolveUrl(matched[1]);
      }
    });
  });

  const socket = new WebSocket(wsUrl);
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", () => {
      resolveOpen();
    });
    socket.addEventListener("error", () => {
      rejectOpen(new Error("Failed to connect to headless browser WebSocket"));
    });
  });

  const client = new CdpClient(socket);
  const contexts: CdpContextId[] = [];

  return {
    async newPage(): Promise<BrowserPage> {
      const ctxReply = await client.send("Target.createBrowserContext");
      const context = ctxReply["browserContextId"];
      if (!isCdpContextId(context)) throw new Error("Missing browserContextId");
      contexts.push(context);
      const pageReply = await client.send("Target.createTarget", { url: "about:blank", browserContextId: context });
      const pageToken = pageReply["targetId"];
      if (typeof pageToken !== "string") throw new Error("Missing targetId");
      const attachReply = await client.send("Target.attachToTarget", { targetId: pageToken, flatten: true });
      const session = attachReply["sessionId"];
      if (!isCdpSessionId(session)) throw new Error("Missing sessionId");
      await client.send("Page.enable", {}, session);
      await client.send("Runtime.enable", {}, session);
      return new BrowserPage(client, session, context);
    },
    async close(): Promise<void> {
      for (const context of contexts) {
        await client.send("Target.disposeBrowserContext", { browserContextId: context }).catch(() => undefined);
      }
      client.close();
      proc.kill();
      await new Promise<void>((resolveExit) => {
        if (proc.exitCode !== null) {
          resolveExit();
          return;
        }
        proc.once("exit", () => {
          resolveExit();
        });
        setTimeout(resolveExit, 2000);
      });
      await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

let browser: HeadlessBrowser;
let home: string;
let identityStore: SqliteIdentityStore;
let cardStore: SqliteCardStore;
let chatStore: SqliteChatStore;
let liveHub: InMemoryLiveHub;
let oauth: QueueOAuthPort;
let board: BoardServer;
let kitchenStore: KitchenStore;
let deliverer: Deliverer;

beforeAll(async () => {
  const viteBin = resolve(REPO_ROOT, "node_modules", "vite", "bin", "vite.js");
  const buildOutcome = spawnSync(process.execPath, [viteBin, "build"], { cwd: REPO_ROOT, encoding: "utf8" });
  if (buildOutcome.status !== 0) {
    throw new Error("vite build failed: " + buildOutcome.stderr + "\n" + buildOutcome.stdout);
  }
  browser = await launchHeadlessBrowser();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tkitchen-web-e2e-"));
  const dbPath = join(home, "board.db");
  const fixedClock = { now: (): Date => new Date(1_700_000_000_000) };
  identityStore = new SqliteIdentityStore(dbPath);
  cardStore = new SqliteCardStore(dbPath);
  chatStore = new SqliteChatStore(dbPath);
  liveHub = new InMemoryLiveHub();
  oauth = new QueueOAuthPort({
    owner: { githubId: 1, login: "owner" },
    alice: { githubId: 2, login: "alice" },
  });
  const identities = new IdentityService({
    store: identityStore,
    oauth,
    clock: fixedClock,
    ids: new CountingIds(),
    ownerId: userIdFromGithub(1),
  });
  const cards = new CardService({ store: cardStore, clock: fixedClock, ids: new CountingIds() });
  kitchenStore = new KitchenStore(join(home, "kitchen.db"), { busyTimeoutMs: 0 });
  deliverer = new Deliverer({
    mailbox: chatStore,
    inbox: {
      insertTrigger: (trigger) => kitchenStore.insertEvent(trigger),
      hasTrigger: (key) => kitchenStore.hasEvent(key),
    },
    clock: { now: (): Date => new Date() },
    scheduler: {
      sleep: (ms: number): Promise<void> =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }),
    },
    machine: "web-e2e-machine",
    onChange: (letter: WaiterLetter, status: LetterStatus) => {
      if (status !== "delivered" && status !== "failed") return;
      const label = chatStore.waiterLabel(letter.entryId) ?? waiterLabelOf(status, null, null, 0);
      liveHub.broadcast(cards.listMemberIds(letter.cardId), "waiter_status", {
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
  const publishChatEntry = (entry: ChatEntry): void => {
    liveHub.broadcast(cards.listMemberIds(entry.cardId), "message_created", { message: wireChatEntry(entry) });
  };
  board = await startBoardServer({
    port: 0,
    host: "127.0.0.1",
    webRoot: WEB_ROOT,
    identities,
    cards,
    chat,
    live: liveHub,
    publishChatEntry,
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

describe("board web UI E2E", () => {
  it("two users sign in, join by invite link, chat live with @waiter picker, and removal clears board and stops chat", async () => {
    const ownerPage = await browser.newPage();
    const alicePage = await browser.newPage();

    oauth.setNextLogin("owner");
    await ownerPage.navigate(board.url + "/");
    await ownerPage.waitForText("Sign in with GitHub");
    await ownerPage.clickButtonByText("Sign in with GitHub");
    await ownerPage.waitForText("New card");
    expect(await ownerPage.evaluate("document.querySelector('[data-testid=\"signed-in-login\"]')?.textContent")).toBe(
      "owner",
    );

    await ownerPage.clickButtonByText("New card");
    await ownerPage.focusAndType("#new-card-title", "Card 1");
    await ownerPage.clickButtonByText("Create card");
    await ownerPage.waitForText("Card 1");

    await ownerPage.clickButtonByText("Copy invite link");
    const inviteUrl = await ownerPage.waitFor(
      "document.querySelector('[data-testid^=\"invite-url-\"]')?.textContent ?? ''",
    );
    expect(typeof inviteUrl).toBe("string");
    expect(String(inviteUrl)).toContain("/invite/");

    await ownerPage.clickButtonByText("Chat");
    await ownerPage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");

    oauth.setNextLogin("alice");
    await alicePage.navigate(String(inviteUrl));
    await alicePage.waitForText("Card 1");
    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    expect(await alicePage.evaluate("document.querySelector('[data-testid=\"signed-in-login\"]')?.textContent")).toBe(
      "alice",
    );
    expect(await alicePage.evaluate("document.body.innerText.includes('New card')")).toBe(false);
    expect(await alicePage.evaluate("document.body.innerText.includes('Delete card')")).toBe(false);

    await alicePage.clickButtonByText("Doing");
    await ownerPage.waitFor(
      "document.querySelector('[data-testid=\"column-doing\"]')?.textContent?.includes('Card 1') === true",
    );

    await alicePage.focusAndType('textarea[aria-label="Chat composer"]', "please check @w");
    await alicePage.waitFor("document.querySelector('[data-testid=\"mention-picker\"]') !== null");
    await alicePage.pressKey("Enter");
    await alicePage.waitFor(
      "document.querySelector('textarea[aria-label=\"Chat composer\"]')?.value === 'please check @waiter '",
    );
    await alicePage.focusAndType('textarea[aria-label="Chat composer"]', "status");
    await alicePage.clickButtonByText("Send");

    await alicePage.waitForText("please check @waiter status");
    await ownerPage.waitForText("please check @waiter status");
    expect(
      await ownerPage.evaluate(
        "document.querySelector('[data-testid=\"chat-entry-1\"]')?.textContent?.includes('@waiter') === true",
      ),
    ).toBe(true);

    await ownerPage.clickButtonByText("Reply");
    await ownerPage.focusAndType('textarea[aria-label="Chat composer"]', "on it");
    await ownerPage.clickButtonByText("Send");
    await alicePage.waitForText("on it");

    await ownerPage.waitFor("document.querySelector('[data-testid=\"member-github:2\"]') !== null");
    await ownerPage.clickSelector('button[aria-label="Remove alice"]');

    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') === null");
    await alicePage.waitForText("No cards yet — ask the owner for an invite.");
    await alicePage.waitForText("This card was removed from your board and its chat has closed.");

    await alicePage.navigate(String(inviteUrl));
    await alicePage.waitForText("This invite link is no longer valid");
  }, 120_000);

  it("composer reuses its Order slip after a failed send", async () => {
    const page = await browser.newPage();
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Retry Card");
    await page.clickButtonByText("Create card");
    await page.clickSelector('button[aria-label="Open chat for Retry Card"]');
    await page.evaluate(`(() => {
      const fetchOriginal = window.fetch.bind(window);
      window.postedSlips = [];
      window.fetch = async (url, options) => {
        if (typeof url !== "string" || !url.endsWith("/messages") || options?.method !== "POST") {
          return fetchOriginal(url, options);
        }
        window.postedSlips.push(JSON.parse(options.body).orderSlip);
        const response = await fetchOriginal(url, options);
        if (window.postedSlips.length === 1) throw new TypeError("response lost");
        return response;
      };
    })()`);
    const composer = 'textarea[aria-label="Chat composer"]';
    await page.focusAndType(composer, "Send once");
    await page.clickButtonByText("Send");
    await page.waitFor("window.postedSlips.length === 1");
    const first = await page.evaluate("window.postedSlips[0]");
    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await page.waitForText("Could not send chat entry");
    await page.clickButtonByText("Send");
    await page.waitFor("document.querySelector(" + JSON.stringify(composer) + ")?.value === ''");
    expect(await page.evaluate("window.postedSlips")).toEqual([first, first]);
    expect(await page.evaluate('document.querySelectorAll("[data-entry-seq]").length')).toBe(1);
    await page.waitForText("Send once");

    await page.focusAndType(composer, "Next Send");
    await page.clickButtonByText("Send");
    await page.waitForText("Next Send");
    const next = await page.evaluate("window.postedSlips[2]");
    expect(next).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(next).not.toBe(first);
  }, 120_000);

  it("waiter status label updates live and Retry recovers", async () => {
    const ownerPage = await browser.newPage();
    const alicePage = await browser.newPage();
    oauth.setNextLogin("owner");
    await ownerPage.navigate(board.url + "/");
    await ownerPage.clickButtonByText("Sign in with GitHub");
    await ownerPage.waitForText("New card");
    await ownerPage.clickButtonByText("New card");
    await ownerPage.focusAndType("#new-card-title", "Waiter Status Card");
    await ownerPage.clickButtonByText("Create card");
    await ownerPage.waitForText("Waiter Status Card");
    await ownerPage.clickButtonByText("Copy invite link");
    const inviteUrl = await ownerPage.waitFor(
      "document.querySelector('[data-testid^=\"invite-url-\"]')?.textContent ?? ''",
    );
    await ownerPage.clickButtonByText("Chat");
    await ownerPage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    oauth.setNextLogin("alice");
    await alicePage.navigate(String(inviteUrl));
    await alicePage.waitForText("Waiter Status Card");
    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");

    const lockDb = new DatabaseSync(join(home, "kitchen.db"));
    lockDb.exec("BEGIN IMMEDIATE");
    try {
      await ownerPage.focusAndType('textarea[aria-label="Chat composer"]', "@waiter can you look at this?");
      await ownerPage.clickButtonByText("Send");
      await ownerPage.waitForText("@waiter can you look at this?");
      await alicePage.waitForText("@waiter can you look at this?");
      await ownerPage.waitForText("sending…");
      await alicePage.waitForText("sending…");
      await ownerPage.waitForText("not delivered", 25_000);
      await alicePage.waitForText("not delivered", 25_000);
    } finally {
      lockDb.exec("ROLLBACK");
      lockDb.close();
    }
    await alicePage.clickSelector('button[aria-label="Retry waiter ping"]');
    await ownerPage.waitForText("received", 10_000);
    await alicePage.waitForText("received", 10_000);
    expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(1);
  }, 120_000);

  it("stale GET after a newer waiter frame keeps the newer label", async () => {
    const page = await browser.newPage();
    oauth.setNextLogin("owner");
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.waitForText("New card");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Stale Label Card");
    await page.clickButtonByText("Create card");
    await page.waitForText("Stale Label Card");
    await page.clickSelector('button[aria-label="Open chat for Stale Label Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await page.focusAndType('textarea[aria-label="Chat composer"]', "@waiter stale check");
    await page.clickButtonByText("Send");
    await page.waitForText("@waiter stale check");
    await page.waitForText("received", 10_000);

    const cardIdRaw = String(
      await page.evaluate(
        "document.querySelector('[data-testid=\"card-chat-panel\"]')?.getAttribute('data-card-id') ?? ''",
      ),
    );
    if (!isCardId(cardIdRaw)) throw new Error("bad card id");
    const entry = chatStore.listEntriesAfter(cardIdRaw, 0)[0];
    if (entry === undefined) throw new Error("expected waiter entry");
    const ownerId = userIdFromGithub(1);
    const broadcastLabel = (): void => {
      const label = chatStore.waiterLabel(entry.id);
      if (label === null) throw new Error("expected waiter label");
      liveHub.broadcast([ownerId], "waiter_status", {
        cardId: cardIdRaw,
        entryId: entry.id,
        status: label.status,
        ...(label.reason === undefined ? {} : { reason: label.reason }),
        rev: label.rev,
      });
    };

    expect(chatStore.setAnswer(entry.id, "thinking", null)).toBe(2);
    broadcastLabel();
    await page.waitForText("thinking…");
    expect(chatStore.setAnswer(entry.id, "replied", null)).toBe(3);
    broadcastLabel();
    await page.waitForText("replied");

    await page.evaluate(`(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        const response = await original(url, options);
        if (typeof url !== "string" || !url.includes("/messages") || (options?.method ?? "GET") !== "GET") return response;
        const body = await response.clone().json();
        for (const message of body.messages ?? []) {
          if (message.waiter) message.waiter = { status: "thinking", rev: 2 };
        }
        return new Response(JSON.stringify(body), { status: response.status, headers: { "content-type": "application/json" } });
      };
    })()`);
    await page.clickSelector('button[aria-label="Close chat"]');
    await page.clickSelector('button[aria-label="Open chat for Stale Label Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await page.waitForText("replied");
    expect(await page.evaluate("document.body.innerText.includes('thinking…')")).toBe(false);

    expect(chatStore.setAnswer(entry.id, "not_answered", "waiter error")).toBe(4);
    broadcastLabel();
    await page.waitForText("not answered · waiter error");
  }, 120_000);

  it("close sharing and delete card update clients live and sign out returns to GitHub login", async () => {
    const ownerPage = await browser.newPage();
    const alicePage = await browser.newPage();

    oauth.setNextLogin("owner");
    await ownerPage.navigate(board.url + "/");
    await ownerPage.clickButtonByText("Sign in with GitHub");
    await ownerPage.waitForText("New card");

    await ownerPage.clickButtonByText("New card");
    await ownerPage.focusAndType("#new-card-title", "Shared Card");
    await ownerPage.clickButtonByText("Create card");
    await ownerPage.waitForText("Shared Card");

    await ownerPage.clickButtonByText("Copy invite link");
    const inviteUrl = await ownerPage.waitFor(
      "document.querySelector('[data-testid^=\"invite-url-\"]')?.textContent ?? ''",
    );

    oauth.setNextLogin("alice");
    await alicePage.navigate(String(inviteUrl));
    await alicePage.waitForText("Shared Card");
    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");

    await ownerPage.clickButtonByText("Close sharing");
    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') === null");
    await alicePage.waitForText("No cards yet — ask the owner for an invite.");

    await ownerPage.clickButtonByText("Delete card");
    await ownerPage.clickButtonByText("Confirm delete");
    await ownerPage.waitForNoText("Shared Card");

    await ownerPage.clickButtonByText("Sign out");
    await ownerPage.waitForText("Sign in with GitHub");
  }, 120_000);

  it("waiter reply appears and is not a member", async () => {
    const page = await browser.newPage();
    oauth.setNextLogin("owner");
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.waitForText("New card");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Waiter Reply Card");
    await page.clickButtonByText("Create card");
    await page.waitForText("Waiter Reply Card");
    await page.clickSelector('button[aria-label="Open chat for Waiter Reply Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    const membersBefore = await page.evaluate("document.querySelectorAll('[data-testid^=\"member-\"]').length");
    const cardIdRaw = await page.evaluate("fetch('/v1/cards').then((r) => r.json()).then((b) => b.cards[0].id)");
    if (typeof cardIdRaw !== "string" || !isCardId(cardIdRaw)) throw new Error("bad card id from board");
    const waiterId = "wr000000000000000000000000000020";
    if (!isChatEntryId(waiterId)) throw new Error("bad waiter entry id");
    const saved = chatStore.appendWaiterEntry({
      id: waiterId,
      cardId: cardIdRaw,
      replyToId: null,
      text: "waiter says hello",
      createdAt: "2026-01-01T00:05:00.000Z",
    });
    liveHub.broadcast(cardStore.listMemberIds(cardIdRaw), "message_created", { message: wireChatEntry(saved.entry) });
    await page.waitForText("waiter says hello");
    await page.waitForText("waiter");
    expect(await page.evaluate("document.querySelector('[data-testid=\"member-waiter\"]') !== null")).toBe(false);
    expect(await page.evaluate("document.querySelectorAll('[data-testid^=\"member-\"]').length")).toBe(membersBefore);
  }, 120_000);

  it("waiter entry has the waiter badge", async () => {
    const page = await browser.newPage();
    oauth.setNextLogin("owner");
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.waitForText("New card");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Waiter Badge Card");
    await page.clickButtonByText("Create card");
    await page.waitForText("Waiter Badge Card");
    await page.clickSelector('button[aria-label="Open chat for Waiter Badge Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await page.focusAndType('textarea[aria-label="Chat composer"]', "member note here");
    await page.clickButtonByText("Send");
    await page.waitForText("member note here");
    const cardIdRaw = await page.evaluate("fetch('/v1/cards').then((r) => r.json()).then((b) => b.cards[0].id)");
    if (typeof cardIdRaw !== "string" || !isCardId(cardIdRaw)) throw new Error("bad card id from board");
    const waiterId = "wr000000000000000000000000000021";
    if (!isChatEntryId(waiterId)) throw new Error("bad waiter entry id");
    const saved = chatStore.appendWaiterEntry({
      id: waiterId,
      cardId: cardIdRaw,
      replyToId: null,
      text: "badge waiter reply",
      createdAt: "2026-01-01T00:06:00.000Z",
    });
    liveHub.broadcast(cardStore.listMemberIds(cardIdRaw), "message_created", { message: wireChatEntry(saved.entry) });
    await page.waitForText("badge waiter reply");
    const memberSeq = chatStore.listEntriesAfter(cardIdRaw, 0).find((entry) => entry.authorId !== "waiter")?.seq;
    const rows = await page.evaluate(
      "(() => [...document.querySelectorAll('[data-testid^=\"chat-entry-\"]')].map((row) => ({ seq: row.getAttribute('data-entry-seq'), badge: row.querySelector('[data-testid=\"waiter-badge\"]')?.textContent?.trim() ?? null })))()",
    );
    expect(rows).toContainEqual({ seq: String(saved.entry.seq), badge: "waiter" });
    expect(rows).toContainEqual({ seq: String(memberSeq), badge: null });
  }, 120_000);

  it("every waiter label renders", async () => {
    const page = await browser.newPage();
    oauth.setNextLogin("owner");
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.waitForText("New card");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Waiter Label Card");
    await page.clickButtonByText("Create card");
    await page.waitForText("Waiter Label Card");
    await page.clickSelector('button[aria-label="Open chat for Waiter Label Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await page.focusAndType('textarea[aria-label="Chat composer"]', "@waiter label tour");
    await page.clickButtonByText("Send");
    await page.waitForText("@waiter label tour");
    await page.waitForText("received", 10_000);
    const cardIdRaw = String(
      await page.evaluate(
        "document.querySelector('[data-testid=\"card-chat-panel\"]')?.getAttribute('data-card-id') ?? ''",
      ),
    );
    if (!isCardId(cardIdRaw)) throw new Error("bad card id");
    const entry = chatStore.listEntriesAfter(cardIdRaw, 0)[0];
    if (entry === undefined) throw new Error("expected waiter entry");
    const ownerId = userIdFromGithub(1);
    let rev = chatStore.waiterLabel(entry.id)?.rev ?? 0;
    const seen: string[] = [];
    const steps: Array<{ status: string; reason?: string; needle: string; retry: boolean }> = [
      { status: "sending", needle: "sending…", retry: false },
      { status: "received", needle: "received", retry: false },
      { status: "thinking", needle: "thinking…", retry: false },
      { status: "replied", needle: "replied", retry: false },
      { status: "not_answered", reason: "waiter timed out", needle: "waiter timed out", retry: true },
      { status: "not_delivered", needle: "not delivered", retry: true },
    ];
    for (const step of steps) {
      rev += 1;
      liveHub.broadcast([ownerId], "waiter_status", {
        cardId: cardIdRaw,
        entryId: entry.id,
        status: step.status,
        ...(step.reason === undefined ? {} : { reason: step.reason }),
        rev,
      });
      await page.waitFor(
        "document.querySelector('[data-testid=\"waiter-label\"]')?.getAttribute('data-waiter-status') === " +
          JSON.stringify(step.status),
      );
      const state = await page.evaluate(
        "(() => { const el = document.querySelector('[data-testid=\"waiter-label\"]'); return { text: el?.textContent?.trim() ?? '', retry: el?.querySelector('button[aria-label=\"Retry waiter ping\"]') !== null && el?.querySelector('button[aria-label=\"Retry waiter ping\"]') !== undefined }; })()",
      );
      if (!isRecord(state) || typeof state["text"] !== "string") throw new Error("bad label state");
      expect(state["text"]).toContain(step.needle);
      expect(state["retry"]).toBe(step.retry);
      seen.push(state["text"]);
    }
    expect(new Set(seen).size).toBe(steps.length);
  }, 120_000);

  it("retry on not answered posts waiter-retry", async () => {
    const page = await browser.newPage();
    oauth.setNextLogin("owner");
    await page.navigate(board.url + "/");
    await page.clickButtonByText("Sign in with GitHub");
    await page.waitForText("New card");
    await page.clickButtonByText("New card");
    await page.focusAndType("#new-card-title", "Retry Not Answered Card");
    await page.clickButtonByText("Create card");
    await page.waitForText("Retry Not Answered Card");
    await page.clickSelector('button[aria-label="Open chat for Retry Not Answered Card"]');
    await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await page.focusAndType('textarea[aria-label="Chat composer"]', "@waiter will not answer");
    await page.clickButtonByText("Send");
    await page.waitForText("@waiter will not answer");
    await page.waitForText("received", 10_000);
    const cardIdRaw = String(
      await page.evaluate(
        "document.querySelector('[data-testid=\"card-chat-panel\"]')?.getAttribute('data-card-id') ?? ''",
      ),
    );
    if (!isCardId(cardIdRaw)) throw new Error("bad card id");
    const entry = chatStore.listEntriesAfter(cardIdRaw, 0)[0];
    if (entry === undefined) throw new Error("expected waiter entry");
    const ownerId = userIdFromGithub(1);
    const broadcastLabel = (): void => {
      const label = chatStore.waiterLabel(entry.id);
      if (label === null) throw new Error("expected waiter label");
      liveHub.broadcast([ownerId], "waiter_status", {
        cardId: cardIdRaw,
        entryId: entry.id,
        status: label.status,
        ...(label.reason === undefined ? {} : { reason: label.reason }),
        rev: label.rev,
      });
    };
    expect(chatStore.setAnswer(entry.id, "not_answered", "waiter timed out")).toBeGreaterThan(0);
    broadcastLabel();
    await page.waitForText("not answered · waiter timed out");
    await page.evaluate(`(() => {
      window.retryPosts = 0;
      const original = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        if (typeof url === "string" && url.includes("/waiter-retry") && (options?.method ?? "GET") === "POST") {
          window.retryPosts += 1;
          return new Response(JSON.stringify({ ok: true, status: "received" }), { status: 202, headers: { "content-type": "application/json" } });
        }
        return original(url, options);
      };
    })()`);
    await page.clickSelector('button[aria-label="Retry waiter ping"]');
    await page.waitFor("window.retryPosts === 1");
    expect(await page.evaluate("document.body.innerText.includes('Could not retry waiter ping')")).toBe(false);
    expect(
      await page.evaluate(
        "document.querySelector('[data-testid=\"waiter-label\"]')?.getAttribute('data-waiter-status')",
      ),
    ).toBe("not_answered");
    expect(chatStore.setAnswer(entry.id, "thinking", null)).toBeGreaterThan(0);
    broadcastLabel();
    await page.waitFor(
      "document.querySelector('[data-testid=\"waiter-label\"]')?.getAttribute('data-waiter-status') === 'thinking'",
    );
  }, 120_000);

  it("switching cards clears unsent drafts and idle invitee appears immediately for owner removal", async () => {
    const ownerPage = await browser.newPage();
    const alicePage = await browser.newPage();

    oauth.setNextLogin("owner");
    await ownerPage.navigate(board.url + "/");
    await ownerPage.clickButtonByText("Sign in with GitHub");
    await ownerPage.waitForText("New card");

    await ownerPage.clickButtonByText("New card");
    await ownerPage.focusAndType("#new-card-title", "Card A");
    await ownerPage.clickButtonByText("Create card");
    await ownerPage.waitForText("Card A");
    await ownerPage.waitFor("document.querySelector('#new-card-title') === null");

    await ownerPage.clickButtonByText("New card");
    await ownerPage.focusAndType("#new-card-title", "Card B");
    await ownerPage.clickButtonByText("Create card");
    await ownerPage.waitForText("Card B");

    await ownerPage.clickSelector('button[aria-label="Open chat for Card A"]');
    await ownerPage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
    await ownerPage.focusAndType('textarea[aria-label="Chat composer"]', "draft for Card A");
    expect(await ownerPage.evaluate("document.querySelector('textarea[aria-label=\"Chat composer\"]')?.value")).toBe(
      "draft for Card A",
    );

    await ownerPage.clickSelector('button[aria-label="Open chat for Card B"]');
    await ownerPage.waitFor(
      "document.querySelector('[data-testid=\"card-chat-panel\"]')?.textContent?.includes('Card B') === true",
    );
    expect(await ownerPage.evaluate("document.querySelector('textarea[aria-label=\"Chat composer\"]')?.value")).toBe(
      "",
    );

    await ownerPage.waitFor(
      "(() => { const card = document.querySelector('[data-card-title=\"Card A\"]'); const btn = [...(card?.querySelectorAll('button') ?? [])].find((n) => n.textContent?.trim() === 'Copy invite link'); if (!btn) return false; btn.click(); return true; })()",
    );
    const inviteUrl = await ownerPage.waitFor(
      "document.querySelector('[data-card-title=\"Card A\"] [data-testid^=\"invite-url-\"]')?.textContent ?? ''",
    );
    expect(String(inviteUrl)).toContain("/invite/");

    oauth.setNextLogin("alice");
    await alicePage.navigate(String(inviteUrl));
    await alicePage.waitForText("Card A");
    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");

    await ownerPage.waitFor(
      'document.querySelector(\'[data-card-title="Card A"] [data-testid="member-github:2"]\') !== null',
    );
    await ownerPage.clickSelector('[data-card-title="Card A"] [data-testid="member-github:2"] button');

    await alicePage.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') === null");
    await alicePage.waitForText("No cards yet — ask the owner for an invite.");
  }, 120_000);
});
