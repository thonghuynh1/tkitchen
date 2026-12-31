import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { CardService, isCardId } from "../../cards/index.ts";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { ChatService, isChatEntryId, wireChatEntry } from "../../chat/index.ts";
import { buildBoardJudge, buildPublishChatEntry, parseJudgeCaps } from "../../cli/adapters.ts";
import type { JudgeRouter, JudgeRunner } from "../../judge/index.ts";
import { SqliteIdentityStore } from "../../identities/adapters.ts";
import { IdentityService, userIdFromGithub } from "../../identities/index.ts";
import type { GitHubOAuthPort, GitHubProfile } from "../../identities/index.ts";
import { InMemoryLiveHub } from "../../live/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterLabelOf } from "../../waiter/index.ts";
import type { LetterStatus, WaiterLetter } from "../../waiter/index.ts";
import { startBoardServer } from "../adapters.ts";
import type { BoardServer } from "../index.ts";

import { launchHeadlessBrowser, sleep } from "./headless-browser.ts";
import type { BrowserPage, HeadlessBrowser } from "./headless-browser.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const WEB_ROOT = resolve(REPO_ROOT, "dist", "web");

class QueueOAuthPort implements GitHubOAuthPort {
  private nextCode = "owner";

  private readonly profiles: Record<string, GitHubProfile>;

  constructor(profiles: Record<string, GitHubProfile>) {
    this.profiles = profiles;
  }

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class CountingIds {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return "00000000-0000-4000-8000-" + String(this.counter).padStart(12, "0");
  }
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
let judgeStore: KitchenStore;
let router: JudgeRouter | undefined;
let releaseJudge: () => void;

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

async function startWorld(withJudge: boolean): Promise<void> {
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
  judgeStore = new KitchenStore(join(home, "kitchen.db"));
  const judgeGate = new Promise<void>((resolve) => {
    releaseJudge = resolve;
  });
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
      if (status === "delivered") router?.notify();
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
  const publishChatEntry = buildPublishChatEntry(cards, liveHub);
  const runner: JudgeRunner = {
    check: () => Promise.resolve({ ready: true, model: "scripted", contextWindow: 100_000 }),
    run: async ({ pingSeqs }) => {
      await judgeGate;
      return {
        ok: true,
        moves: pingSeqs.map((to) => ({ kind: "reply", to, text: "answer to " + String(to) })),
        tokens: null,
        sessionFile: null,
      };
    },
  };
  router = withJudge
    ? buildBoardJudge({
        store: judgeStore,
        chat,
        chatStore,
        cardStore,
        cards,
        live: liveHub,
        publishChatEntry,
        ownerLogin: () => identityStore.getUser(userIdFromGithub(1))?.login ?? null,
        runner,
        caps: parseJudgeCaps({}),
      })
    : undefined;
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
  deliverer.wake();
  await router?.start();
}

const RM_MAX_RETRIES = 10;
const RM_RETRY_DELAY_MS = 100;

afterEach(async () => {
  await router?.stop();
  deliverer.stop();
  releaseJudge();
  await router?.idle();
  await board.close();
  judgeStore.close();
  kitchenStore.close();
  chatStore.close();
  cardStore.close();
  identityStore.close();
  await rm(home, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
});

interface ThemeE2ePage {
  readonly addInitScript: (source: string) => Promise<void>;
  readonly clickButtonByText: (label: string) => Promise<void>;
  readonly clickSelector: (selector: string) => Promise<void>;
  readonly evaluate: (expression: string) => Promise<unknown>;
  readonly focusAndType: (selector: string, text: string) => Promise<void>;
  readonly navigate: (url: string) => Promise<void>;
  readonly pressKey: (key: string) => Promise<void>;
  readonly reload: () => Promise<void>;
  readonly waitFor: (expression: string, timeoutMs?: number) => Promise<unknown>;
  readonly waitForText: (text: string, timeoutMs?: number) => Promise<void>;
}

const PLANS_FETCH_INIT_SCRIPT = `(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    if (typeof url === "string" && url === "/api/plans/index") {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "alpha-plan",
              title: "Alpha Plan",
              feature: "alpha",
              openDecisions: 2,
              publishState: "published",
              totalDecisions: 5,
            },
            {
              id: "beta-plan",
              title: "Beta Plan",
              feature: "beta",
              openDecisions: 0,
              publishState: "published",
              totalDecisions: 3,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return originalFetch(url, options);
  };
  document.addEventListener("DOMContentLoaded", () => {
    window.__domReadyTheme = {
      bodyBg: getComputedStyle(document.body).backgroundColor,
      dataTheme: document.documentElement.dataset.theme ?? null,
      hasDarkClass: document.documentElement.classList.contains("dark"),
    };
  });
})()`;

const READ_THEME_SNAPSHOT_EXPR = `(() => {
  const raw = localStorage.getItem("tstack-ui:theme");
  let mode = null;
  if (raw !== null) {
    mode = JSON.parse(raw).mode ?? null;
  }
  return {
    bodyBg: getComputedStyle(document.body).backgroundColor,
    dataTheme: document.documentElement.dataset.theme ?? null,
    hasDarkClass: document.documentElement.classList.contains("dark"),
    hasToggle: document.querySelector('button[data-slot="theme-toggle"]') !== null,
    storedMode: mode,
  };
})()`;

const READ_PLAN_SELECTOR_EXPR = `(() => {
  const view = document.querySelector('[data-testid="card-projections-view"]');
  const trigger = view ? view.querySelector('[aria-label="Select projection plan"]') : null;
  const rawSelect = view ? view.querySelector("select") : null;
  const frame = view ? view.querySelector('iframe[data-testid="card-projections-frame"]') : null;
  return {
    frameSrc: frame ? frame.getAttribute("src") : null,
    hasRawSelect: rawSelect !== null,
    hasTrigger: trigger !== null,
    triggerTag: trigger ? trigger.tagName.toLowerCase() : null,
  };
})()`;

async function readLightThemeState(page: ThemeE2ePage): Promise<unknown> {
  oauth.setNextLogin("owner");
  await page.addInitScript(PLANS_FETCH_INIT_SCRIPT);
  await page.navigate(`${board.url}/`);
  await page.clickButtonByText("Sign in with GitHub");
  await page.waitForText("New card");
  return page.evaluate(READ_THEME_SNAPSHOT_EXPR);
}

async function toggleToDarkTheme(page: ThemeE2ePage): Promise<unknown> {
  await page.clickSelector('button[data-slot="theme-toggle"]');
  await page.waitFor("document.documentElement.dataset.theme === 'dark'");
  return page.evaluate(READ_THEME_SNAPSHOT_EXPR);
}

async function reloadAndReadTheme(page: ThemeE2ePage): Promise<unknown> {
  await page.evaluate("window.__beforeReload = true");
  await page.reload();
  await page.waitFor("typeof window.__beforeReload === 'undefined'");
  await page.waitForText("New card");
  return page.evaluate("window.__domReadyTheme");
}

const READ_DIALOG_OPEN_EXPR = `(() => {
  const dialog = document.querySelector('[role="dialog"]');
  const input = document.querySelector('input#new-card-title[data-slot="input"]');
  return {
    hasDialogRole: dialog !== null,
    hasInputSlot: input !== null,
  };
})()`;

const READ_KIT_CONTROLS_EXPR = `(() => {
  const card = document.querySelector('[data-card-title="Dialog E2E Card"][data-slot="card"]');
  const chatPanel = document.querySelector('[data-testid="card-chat-panel"][data-slot="card"]');
  const textarea = chatPanel ? chatPanel.querySelector('textarea[aria-label="Chat composer"][data-slot="textarea"]') : null;
  const badges = chatPanel ? chatPanel.querySelectorAll('[data-slot="badge"]').length : 0;
  return {
    badgeCount: badges,
    hasCardSlot: card !== null,
    hasChatCardSlot: chatPanel !== null,
    hasTextareaSlot: textarea !== null,
  };
})()`;

const EXPECTED_CHAT_BADGE_COUNT = 2;
const WAITER_RECEIVED_TIMEOUT_MS = 10_000;

async function openNewCardDialog(page: ThemeE2ePage): Promise<unknown> {
  oauth.setNextLogin("owner");
  await page.navigate(`${board.url}/`);
  await page.clickButtonByText("Sign in with GitHub");
  await page.waitForText("New card");
  await page.clickButtonByText("New card");
  await page.waitFor("document.querySelector('[role=\"dialog\"]') !== null");
  return page.evaluate(READ_DIALOG_OPEN_EXPR);
}

async function dismissDialogWithEscape(page: ThemeE2ePage): Promise<boolean> {
  await page.pressKey("Escape");
  await page.waitFor("document.querySelector('[role=\"dialog\"]') === null");
  return Boolean(await page.evaluate("document.querySelector('#new-card-title') === null"));
}

async function createCardFromDialog(page: ThemeE2ePage): Promise<void> {
  await page.clickButtonByText("New card");
  await page.waitFor("document.querySelector('[role=\"dialog\"]') !== null");
  await page.focusAndType("#new-card-title", "Dialog E2E Card");
  await page.clickButtonByText("Create card");
  await page.waitForText("Dialog E2E Card");
  await page.waitFor("document.querySelector('[role=\"dialog\"]') === null");
}

async function openChatAndReadKitControls(page: ThemeE2ePage): Promise<unknown> {
  await page.clickSelector('button[aria-label="Open chat for Dialog E2E Card"]');
  await page.waitFor("document.querySelector('[data-testid=\"card-chat-panel\"]') !== null");
  await page.focusAndType('textarea[aria-label="Chat composer"]', "@waiter hello from kit");
  await page.clickButtonByText("Send");
  await page.waitForText("received", WAITER_RECEIVED_TIMEOUT_MS);
  return page.evaluate(READ_KIT_CONTROLS_EXPR);
}

async function openPlanAndReadSelect(page: ThemeE2ePage): Promise<unknown> {
  await page.clickButtonByText("New card");
  await page.focusAndType("#new-card-title", "Alpha Card");
  await page.clickButtonByText("Create card");
  await page.waitForText("Alpha Card");
  await page.clickSelector('[data-testid^="card-plan-btn-"]');
  await page.waitFor("document.querySelector('[data-testid=\"card-projections-view\"]') !== null");
  return page.evaluate(READ_PLAN_SELECTOR_EXPR);
}

const FABRIC_E2E_PORT = 8796;
const FABRIC_WAIT_STEP_MS = 350;
const FABRIC_WAIT_TIMEOUT_MS = 25_000;
const FABRIC_VIEWPORT_WIDTH = 1360;
const FABRIC_VIEWPORT_HEIGHT = 900;
const ZERO_BYTES = 0;
const ZERO_TOGGLES = 0;
const ONE_TOGGLE = 1;

const READ_FABRIC_PARITY_EXPR = `(() => {
  const frame = document.querySelector('iframe[data-testid="card-projections-frame"]');
  const idoc = frame ? frame.contentDocument : null;
  const ws = idoc ? idoc.querySelector(".workspace") : null;
  const raw = localStorage.getItem("tstack-ui:theme");
  let mode = null;
  if (raw !== null) {
    mode = JSON.parse(raw).mode ?? null;
  }
  return {
    iframeDarkAttr: idoc ? (idoc.documentElement.dataset.theme ?? "") : null,
    iframeToggleCount: idoc ? idoc.querySelectorAll('[aria-label="Toggle theme"]').length : -1,
    iframeWorkspaceBg: ws ? getComputedStyle(ws).backgroundColor : null,
    outerBodyBg: getComputedStyle(document.body).backgroundColor,
    outerDarkAttr: document.documentElement.dataset.theme ?? null,
    outerHasDarkClass: document.documentElement.classList.contains("dark"),
    outerToggleCount: document.querySelectorAll('button[data-slot="theme-toggle"]').length,
    storedMode: mode,
  };
})()`;

const WAIT_PROJECTIONS_IFRAME_EXPR = `(() => {
  const frame = document.querySelector('iframe[data-testid="card-projections-frame"]');
  const idoc = frame ? frame.contentDocument : null;
  return idoc !== null && idoc.querySelector(".workspace") !== null && idoc.querySelector(".topbar") !== null;
})()`;

const WAIT_BOTH_DARK_EXPR = `(() => {
  const frame = document.querySelector('iframe[data-testid="card-projections-frame"]');
  const idoc = frame ? frame.contentDocument : null;
  return document.documentElement.dataset.theme === "dark" && idoc !== null && idoc.documentElement.dataset.theme === "dark";
})()`;

const FABRIC_DOM_READY_SCRIPT = `(() => {
  document.addEventListener("DOMContentLoaded", () => {
    window.__domReadyTheme = {
      bodyBg: getComputedStyle(document.body).backgroundColor,
      dataTheme: document.documentElement.dataset.theme ?? null,
      hasDarkClass: document.documentElement.classList.contains("dark"),
    };
  });
})()`;

const FABRIC_PROBE_SPEC = {
  behavior: {
    statechart: {
      states: [
        { id: "draft", kind: "initial" },
        { id: "approved", kind: "terminal" },
      ],
      transitions: [
        { action: "approve", effects: ["mark_approved"], from: "draft", id: "t1", roles: ["owner"], to: "approved" },
      ],
    },
    unchanged: [{ id: "UNC-1", rule: "Approved plans remain immutable.", scope: "lifecycle" }],
  },
  decisions: [
    {
      axis: "policy",
      id: "D1",
      kind: "design",
      options: [
        { effect: "fast", id: "opt-a", label: "Option A" },
        { effect: "strict", id: "opt-b", label: "Option B" },
      ],
      question: "Pick rollout mode?",
      status: "open",
    },
  ],
  meta: {
    baseRef: "main",
    feature: "fabric-probe",
    id: "fabric-probe",
    prompt: "Verify Dynamic Fabric Projections theme parity end to end.",
    publishState: "draft",
    repos: ["tkitchen"],
    schemaVersion: "0.1",
    targets: [
      { entryFile: "fabric/src/boot.js", id: "tkitchen-fabric", label: "tkitchen Fabric", stack: "Cloudflare Workers" },
    ],
    title: "Fabric Probe Plan",
    updatedAt: "2026-12-28T00:00:00.000Z",
  },
  references: [],
};

function buildWranglerCommand(persistDir: string): { readonly args: string[]; readonly cmd: string } {
  const flags = `--port ${String(FABRIC_E2E_PORT)} --ip 127.0.0.1 --persist-to ${persistDir} --show-interactive-dev-session=false`;
  if (process.platform === "win32") {
    return { args: ["/d", "/s", "/c", `npx wrangler dev ${flags}`], cmd: "cmd.exe" };
  }
  return {
    args: [
      "wrangler",
      "dev",
      "--port",
      String(FABRIC_E2E_PORT),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      persistDir,
      "--show-interactive-dev-session=false",
    ],
    cmd: "npx",
  };
}

async function removeDirQuietly(dir: string): Promise<boolean> {
  try {
    await rm(dir, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
    return true;
  } catch {
    return false;
  }
}

async function waitForFabricHealth(baseUrl: string, startedAt: number, getLogs: () => string): Promise<void> {
  try {
    const res = await fetch(`${baseUrl}/_kernel/health`);
    if (res.ok) {
      return;
    }
  } catch {
    if (Date.now() - startedAt >= FABRIC_WAIT_TIMEOUT_MS) {
      throw new Error(`Timed out waiting for Dynamic Fabric kernel:\n${getLogs()}`);
    }
  }
  if (Date.now() - startedAt >= FABRIC_WAIT_TIMEOUT_MS) {
    throw new Error(`Timed out waiting for Dynamic Fabric kernel:\n${getLogs()}`);
  }
  await sleep(FABRIC_WAIT_STEP_MS);
  await waitForFabricHealth(baseUrl, startedAt, getLogs);
}

interface PublishAppInput {
  readonly baseUrl: string;
  readonly entryFile: string;
  readonly helperFile: string;
  readonly mount: string;
}

async function publishFabricApp(input: PublishAppInput): Promise<void> {
  const appsDir = resolve(REPO_ROOT, "fabric", "apps");
  const [indexJs, helperJs] = await Promise.all([
    readFile(join(appsDir, input.entryFile), "utf8"),
    readFile(join(appsDir, input.helperFile), "utf8"),
  ]);
  const res = await fetch(`${input.baseUrl}/_kernel/publish`, {
    body: JSON.stringify({
      author: "web-e2e",
      files: { [input.helperFile]: helperJs, "index.js": indexJs },
      mount: input.mount,
      note: `e2e ${input.mount}`,
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`Failed to publish ${input.mount}: ${await res.text()}`);
  }
}

async function seedFabricProbeWorld(baseUrl: string): Promise<void> {
  await publishFabricApp({ baseUrl, entryFile: "board.js", helperFile: "board-helpers.js", mount: "/" });
  await publishFabricApp({
    baseUrl,
    entryFile: "projections.js",
    helperFile: "projections-helpers.js",
    mount: "/projections",
  });
  const cardRes = await fetch(`${baseUrl}/v1/cards`, {
    body: JSON.stringify({ column: "doing", title: "fabric-probe card" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!cardRes.ok) {
    throw new Error(`Failed to seed fabric card: ${await cardRes.text()}`);
  }
  const planRes = await fetch(`${baseUrl}/api/plans/fabric-probe/publish`, {
    body: JSON.stringify({ spec: FABRIC_PROBE_SPEC }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  if (!planRes.ok) {
    throw new Error(`Failed to seed fabric plan: ${await planRes.text()}`);
  }
}

const EXIT_SUCCESS = 0;
const CHILD_WAIT_STEP_MS = 50;
const WRANGLER_STOP_TIMEOUT_MS = 5000;

async function waitUntilCondition(check: () => boolean, deadline: number): Promise<boolean> {
  if (check()) {
    return true;
  }
  if (Date.now() >= deadline) {
    return false;
  }
  await sleep(CHILD_WAIT_STEP_MS);
  return waitUntilCondition(check, deadline);
}

async function runAssetScript(scriptPath: string): Promise<void> {
  const child = spawn(process.execPath, [scriptPath], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let closed = false;
  child.stdout.on("data", (chunk: Readonly<Buffer>) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Readonly<Buffer>) => {
    output += chunk.toString();
  });
  child.once("close", () => {
    closed = true;
  });
  await waitUntilCondition(() => closed, Date.now() + FABRIC_WAIT_TIMEOUT_MS);
  if (child.exitCode !== EXIT_SUCCESS) {
    throw new Error(`fabric:assets failed (code ${String(child.exitCode)}):\n${output}`);
  }
}

async function ensureFabricPublicReady(): Promise<void> {
  await runAssetScript(resolve(REPO_ROOT, "fabric", "scripts", "sync-assets.mjs"));
  await stat(resolve(REPO_ROOT, "fabric", "public", "board", "index.html"));
  await stat(resolve(REPO_ROOT, "fabric", "public", "projections", "projections.html"));
}

function signalPidStop(pid: number | undefined, fallbackKill: () => void): void {
  if (process.platform === "win32" && typeof pid === "number") {
    spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
    return;
  }
  fallbackKill();
}

function launchWranglerServer(persistDir: string): {
  readonly getLogs: () => string;
  readonly stop: () => Promise<void>;
} {
  const spec = buildWranglerCommand(persistDir);
  const child = spawn(spec.cmd, spec.args, { cwd: resolve(REPO_ROOT, "fabric"), stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  let exited = false;
  child.stdout.on("data", (chunk: Readonly<Buffer>) => {
    logs += chunk.toString();
  });
  child.stderr.on("data", (chunk: Readonly<Buffer>) => {
    logs += chunk.toString();
  });
  child.once("exit", () => {
    exited = true;
  });
  return {
    getLogs: () => logs,
    stop: async (): Promise<void> => {
      if (exited || child.exitCode !== null) {
        return;
      }
      signalPidStop(child.pid, () => {
        child.kill("SIGTERM");
      });
      await waitUntilCondition(() => exited || child.exitCode !== null, Date.now() + WRANGLER_STOP_TIMEOUT_MS);
    },
  };
}

async function waitAndSeedFabric(baseUrl: string, getLogs: () => string): Promise<void> {
  await waitForFabricHealth(baseUrl, Date.now(), getLogs);
  await seedFabricProbeWorld(baseUrl);
}

async function startFabricServer(): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
  await ensureFabricPublicReady();
  const persistDir = await mkdtemp(join(tmpdir(), "tkitchen-fabric-e2e-"));
  const proc = launchWranglerServer(persistDir);
  const baseUrl = `http://127.0.0.1:${String(FABRIC_E2E_PORT)}`;
  try {
    await waitAndSeedFabric(baseUrl, proc.getLogs);
  } catch (error) {
    await proc.stop();
    await removeDirQuietly(persistDir);
    throw error;
  }
  return {
    baseUrl,
    close: async (): Promise<void> => {
      await proc.stop();
      await removeDirQuietly(persistDir);
    },
  };
}

function evidenceFilePath(fileName: string): string {
  return resolve(REPO_ROOT, ".verification-evidence", "shared-ui-kit", fileName);
}

async function openFabricLightView(
  page: Readonly<BrowserPage>,
  baseUrl: string,
): Promise<{ readonly lightParity: unknown; readonly lightSaved: boolean }> {
  await page.setViewport(FABRIC_VIEWPORT_WIDTH, FABRIC_VIEWPORT_HEIGHT);
  await page.addInitScript(FABRIC_DOM_READY_SCRIPT);
  await page.navigate(`${baseUrl}/`);
  await page.waitForText("fabric-probe card");
  await page.clickSelector('[data-testid^="card-plan-btn-"]');
  await page.waitFor(WAIT_PROJECTIONS_IFRAME_EXPR);
  const lightParity = await page.evaluate(READ_FABRIC_PARITY_EXPR);
  const bytes = await page.screenshotToFile(evidenceFilePath("fabric-light.png"));
  return { lightParity, lightSaved: bytes > ZERO_BYTES };
}

async function flipFabricToDark(
  page: Readonly<BrowserPage>,
): Promise<{ readonly darkParity: unknown; readonly darkSaved: boolean }> {
  await page.clickSelector('button[data-slot="theme-toggle"]');
  await page.waitFor(WAIT_BOTH_DARK_EXPR);
  const darkParity = await page.evaluate(READ_FABRIC_PARITY_EXPR);
  const bytes = await page.screenshotToFile(evidenceFilePath("fabric-dark.png"));
  return { darkParity, darkSaved: bytes > ZERO_BYTES };
}

async function reloadFabricDarkView(
  page: Readonly<BrowserPage>,
): Promise<{ readonly domReadyTheme: unknown; readonly reloadedParity: unknown }> {
  await page.evaluate("window.__beforeFabricReload = true");
  await page.reload();
  await page.waitFor("typeof window.__beforeFabricReload === 'undefined'");
  await page.waitFor("document.readyState === 'complete'");
  await page.waitForText("fabric-probe card");
  await page.clickSelector('[data-testid^="card-plan-btn-"]');
  await page.waitFor(WAIT_PROJECTIONS_IFRAME_EXPR);
  const domReadyTheme = await page.evaluate("window.__domReadyTheme");
  const reloadedParity = await page.evaluate(READ_FABRIC_PARITY_EXPR);
  return { domReadyTheme, reloadedParity };
}

async function runFabricThemeParityTest(): Promise<{
  readonly darkParity: unknown;
  readonly domReadyTheme: unknown;
  readonly evidenceSaved: { readonly dark: boolean; readonly light: boolean };
  readonly lightParity: unknown;
  readonly reloadedParity: unknown;
}> {
  const fabric = await startFabricServer();
  try {
    const page = await browser.newPage();
    const light = await openFabricLightView(page, fabric.baseUrl);
    const dark = await flipFabricToDark(page);
    const reloaded = await reloadFabricDarkView(page);
    return {
      darkParity: dark.darkParity,
      domReadyTheme: reloaded.domReadyTheme,
      evidenceSaved: { dark: dark.darkSaved, light: light.lightSaved },
      lightParity: light.lightParity,
      reloadedParity: reloaded.reloadedParity,
    };
  } finally {
    await fabric.close();
  }
}

describe("board web UI E2E", () => {
  beforeEach(() => startWorld(false));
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

  it(
    "boardHeader ThemeToggle persists dark mode across reload and PlanSelector uses tstack-ui-kit Select",
    { timeout: 120_000 },
    async () => {
      expect.hasAssertions();
      const page = await browser.newPage();
      const lightState = await readLightThemeState(page);
      expect(lightState).toStrictEqual({
        bodyBg: "rgb(239, 238, 233)",
        dataTheme: null,
        hasDarkClass: false,
        hasToggle: true,
        storedMode: null,
      });
      const darkState = await toggleToDarkTheme(page);
      expect(darkState).toStrictEqual({
        bodyBg: "rgb(24, 24, 22)",
        dataTheme: "dark",
        hasDarkClass: true,
        hasToggle: true,
        storedMode: "dark",
      });
      const domReadyTheme = await reloadAndReadTheme(page);
      expect(domReadyTheme).toStrictEqual({
        bodyBg: "rgb(24, 24, 22)",
        dataTheme: "dark",
        hasDarkClass: true,
      });
      const selectorState = await openPlanAndReadSelect(page);
      expect(selectorState).toStrictEqual({
        frameSrc: "/projections?plan=alpha-plan",
        hasRawSelect: false,
        hasTrigger: true,
        triggerTag: "button",
      });
    },
  );

  it(
    "newCardDialog renders tstack-ui-kit Dialog with Escape dismiss and card creation",
    { timeout: 120_000 },
    async () => {
      expect.hasAssertions();
      const page = await browser.newPage();
      const dialogOpen = await openNewCardDialog(page);
      expect(dialogOpen).toStrictEqual({
        hasDialogRole: true,
        hasInputSlot: true,
      });
      const afterEscapeClosed = await dismissDialogWithEscape(page);
      expect(afterEscapeClosed).toBe(true);
      await createCardFromDialog(page);
      const controls = await openChatAndReadKitControls(page);
      expect(controls).toStrictEqual({
        badgeCount: EXPECTED_CHAT_BADGE_COUNT,
        hasCardSlot: true,
        hasChatCardSlot: true,
        hasTextareaSlot: true,
      });
    },
  );

  it(
    "live iframe storage sync, reload persistence, single toggle, and Dynamic Fabric theme parity evidence capture",
    { timeout: 120_000 },
    async () => {
      expect.hasAssertions();
      const outcome = await runFabricThemeParityTest();
      const expectedDarkParity = {
        iframeDarkAttr: "dark",
        iframeToggleCount: ZERO_TOGGLES,
        iframeWorkspaceBg: "rgb(24, 24, 22)",
        outerBodyBg: "rgb(24, 24, 22)",
        outerDarkAttr: "dark",
        outerHasDarkClass: true,
        outerToggleCount: ONE_TOGGLE,
        storedMode: "dark",
      };
      expect(outcome.lightParity).toStrictEqual({
        iframeDarkAttr: "",
        iframeToggleCount: ZERO_TOGGLES,
        iframeWorkspaceBg: "rgb(239, 238, 233)",
        outerBodyBg: "rgb(239, 238, 233)",
        outerDarkAttr: null,
        outerHasDarkClass: false,
        outerToggleCount: ONE_TOGGLE,
        storedMode: null,
      });
      expect(outcome.darkParity).toStrictEqual(expectedDarkParity);
      expect(outcome.domReadyTheme).toStrictEqual({
        bodyBg: "rgb(24, 24, 22)",
        dataTheme: "dark",
        hasDarkClass: true,
      });
      expect(outcome.reloadedParity).toStrictEqual(expectedDarkParity);
      expect(outcome.evidenceSaved).toStrictEqual({ dark: true, light: true });
    },
  );
});

async function postGatedPing(): Promise<BrowserPage> {
  const page = await browser.newPage();
  oauth.setNextLogin("owner");
  await page.navigate(board.url + "/");
  await page.clickButtonByText("Sign in with GitHub");
  await page.clickButtonByText("New card");
  await page.focusAndType("#new-card-title", "Judge Card");
  await page.clickButtonByText("Create card");
  await page.clickSelector('button[aria-label="Open chat for Judge Card"]');
  await page.focusAndType('textarea[aria-label="Chat composer"]', "@waiter what next?");
  await page.clickButtonByText("Send");
  await page.waitForText("thinking…");
  return page;
}

describe("board judge web UI E2E", () => {
  beforeEach(() => startWorld(true));

  it("waiter answers live: thinking then replied", async () => {
    const broadcast = vi.spyOn(liveHub, "broadcast");
    try {
      const page = await postGatedPing();
      releaseJudge();
      await page.waitForText("answer to 1");
      await page.waitForText("replied");
      expect(
        await page.evaluate(`(() => {
      const ping = document.querySelector('[data-testid="chat-entry-1"]');
      const answer = document.querySelector('[data-testid="chat-entry-2"]');
      return ping?.parentElement === answer?.parentElement && answer?.querySelector('span')?.textContent === 'waiter';
    })()`),
      ).toBe(true);
      expect(broadcast.mock.calls.filter(([, kind]) => kind === "message_created")).toHaveLength(2);
    } finally {
      broadcast.mockRestore();
    }
  }, 30_000);

  it("waiter answer survives reconnect", async () => {
    const page = await postGatedPing();
    const cardKey = await page.evaluate(`document.querySelector('[data-testid="card-chat-panel"]')?.dataset.cardId`);
    if (typeof cardKey !== "string" || !isCardId(cardKey)) throw new Error("bad card id");
    const ping = chatStore.listEntriesAfter(cardKey, 0)[0];
    if (ping === undefined) throw new Error("missing ping");
    await page.navigate("about:blank");
    await page.waitFor("location.href === 'about:blank'");
    releaseJudge();
    await router?.idle();
    await page.navigate(board.url + "/");
    await page.clickSelector('button[aria-label="Open chat for Judge Card"]');
    await page.waitForText("answer to 1");
    await page.waitForText("replied");
    expect(await page.evaluate("document.body.innerText.includes('thinking…')")).toBe(false);
    const catchUp = `/v1/cards/${encodeURIComponent(cardKey)}/messages?after=${ping.seq}`;
    expect(await page.evaluate(`fetch(${JSON.stringify(catchUp)}).then(response => response.json())`)).toMatchObject({
      messages: [{ authorLogin: "waiter", text: "answer to 1", parentId: ping.id }],
    });
  }, 30_000);
});
