import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "vitest";

type CdpSessionId = string & { readonly cdpSessionIdBrand: "CdpSessionId" };
type CdpContextId = string & { readonly cdpContextIdBrand: "CdpContextId" };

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

  private readonly socket: WebSocket;

  constructor(socket: WebSocket) {
    this.socket = socket;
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

const DEFAULT_DEVICE_SCALE = 1;

export class BrowserPage {
  private readonly client: CdpClient;
  private readonly session: CdpSessionId;
  readonly context: CdpContextId;

  constructor(client: CdpClient, session: CdpSessionId, context: CdpContextId) {
    this.client = client;
    this.session = session;
    this.context = context;
  }

  async navigate(url: string): Promise<void> {
    await this.client.send("Page.navigate", { url }, this.session);
  }

  public async addInitScript(source: string): Promise<void> {
    await this.client.send("Page.addScriptToEvaluateOnNewDocument", { source }, this.session);
  }

  public async reload(): Promise<void> {
    await this.client.send("Page.reload", {}, this.session);
  }

  public async setViewport(width: number, height: number): Promise<void> {
    await this.client.send(
      "Emulation.setDeviceMetricsOverride",
      { deviceScaleFactor: DEFAULT_DEVICE_SCALE, height, mobile: false, width },
      this.session,
    );
  }

  public async screenshotToFile(outputPath: string): Promise<number> {
    const reply = await this.client.send("Page.captureScreenshot", { format: "png" }, this.session);
    const encoded = reply["data"];
    if (typeof encoded !== "string" || encoded === "") {
      throw new Error("Empty screenshot payload");
    }
    await mkdir(dirname(outputPath), { recursive: true });
    const bytes = Buffer.from(encoded, "base64");
    await writeFile(outputPath, bytes);
    const info = await stat(outputPath);
    return info.size;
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

export interface HeadlessBrowser {
  newPage(): Promise<BrowserPage>;
  close(): Promise<void>;
}

function isCdpSessionId(value: unknown): value is CdpSessionId {
  return typeof value === "string" && value.length > 0;
}

function isCdpContextId(value: unknown): value is CdpContextId {
  return typeof value === "string" && value.length > 0;
}

export async function launchHeadlessBrowser(): Promise<HeadlessBrowser> {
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
    }, 15_000);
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

export { sleep };
