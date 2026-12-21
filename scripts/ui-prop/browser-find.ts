import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import type { UiBrowserBinary } from "./types.ts";
import net from "node:net";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { env as processEnv } from "node:process";
import { rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const FALLBACK_PORT = 9222;
const PROBE_DELAY_MS = 120;
const PAGE_TIMEOUT_MS = 10_000;
const CLEANUP_DELAY_MS = 250;
const CLEANUP_RETRIES = 3;
const ZERO = 0;

interface ManagedBrowser {
  readonly bin: string;
  readonly close: () => Promise<void>;
  readonly wsUrl: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function readStrField(rec: Readonly<Record<string, unknown>>, key: string): string {
  const val = rec[key];
  if (typeof val === "string") {
    return val;
  }
  return "";
}

function collectPlaywrightWinCandidates(pwDir: string): UiBrowserBinary[] {
  if (!existsSync(pwDir)) {
    return [];
  }
  const out: UiBrowserBinary[] = [];
  for (const name of readdirSync(pwDir).toReversed()) {
    if (name.startsWith("chromium_headless_shell-")) {
      out.push({
        bin: path.join(pwDir, name, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
        variant: "headless-shell",
      });
    } else if (name.startsWith("chromium-")) {
      out.push({ bin: path.join(pwDir, name, "chrome-win64", "chrome.exe"), variant: "full" });
    }
  }
  return out;
}

function windowsCandidates(): UiBrowserBinary[] {
  const localAppData = processEnv["LOCALAPPDATA"] ?? "";
  return [
    ...collectPlaywrightWinCandidates(path.join(localAppData, "ms-playwright")),
    { bin: String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`, variant: "full" },
    { bin: String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, variant: "full" },
    { bin: String.raw`C:\Program Files\Microsoft\Edge\Application\msedge.exe`, variant: "full" },
  ];
}

function resolveLinuxBin(name: string): string | null {
  try {
    const resolved = execFileSync("which", [name], { encoding: "utf8" }).trim();
    if (resolved.length > ZERO) {
      return resolved;
    }
    return null;
  } catch {
    return null;
  }
}

function linuxCandidates(): UiBrowserBinary[] {
  const out: UiBrowserBinary[] = [];
  for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    const found = resolveLinuxBin(name);
    if (found !== null) {
      out.push({ bin: found, variant: "full" });
    }
  }
  return out;
}

function darwinCandidates(): UiBrowserBinary[] {
  return [
    { bin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", variant: "full" },
    { bin: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", variant: "full" },
  ];
}

function platformCandidates(): UiBrowserBinary[] {
  if (process.platform === "win32") {
    return windowsCandidates();
  }
  if (process.platform === "darwin") {
    return darwinCandidates();
  }
  return linuxCandidates();
}

function findBrowser(): UiBrowserBinary {
  const envBin = processEnv["CHROME_BIN"];
  if (typeof envBin === "string" && existsSync(envBin)) {
    if (envBin.includes("headless-shell")) {
      return { bin: envBin, variant: "headless-shell" };
    }
    return { bin: envBin, variant: "full" };
  }
  const found = platformCandidates().find((candidate) => existsSync(candidate.bin));
  if (!found) {
    throw new Error("No Chromium/Chrome/Edge executable found. Set CHROME_BIN.");
  }
  return found;
}

function readAddressPort(addr: Readonly<net.AddressInfo> | string | null): number {
  if (typeof addr === "object" && addr !== null) {
    return addr.port;
  }
  return FALLBACK_PORT;
}

async function getFreePort(): Promise<number> {
  const srv = net.createServer();
  srv.listen(ZERO, "127.0.0.1");
  await once(srv, "listening");
  const chosen = readAddressPort(srv.address());
  srv.close();
  await once(srv, "close");
  return chosen;
}

function readPageWs(item: unknown): string | null {
  if (!isRecord(item) || item["type"] !== "page") {
    return null;
  }
  const wsUrl = readStrField(item, "webSocketDebuggerUrl");
  if (wsUrl.length > ZERO) {
    return wsUrl;
  }
  return null;
}

function findPageWsUrl(pages: unknown): string | null {
  if (!Array.isArray(pages)) {
    return null;
  }
  for (const item of pages) {
    const wsUrl = readPageWs(item);
    if (wsUrl !== null) {
      return wsUrl;
    }
  }
  return null;
}

async function probePageOnce(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/json/list`);
    if (!res.ok) {
      return null;
    }
    return findPageWsUrl(await res.json());
  } catch {
    return null;
  }
}

async function waitPageUntil(port: number, deadline: number): Promise<string> {
  const wsUrl = await probePageOnce(port);
  if (wsUrl !== null) {
    return wsUrl;
  }
  if (Date.now() >= deadline) {
    throw new Error(`Timed out waiting for CDP page on port ${String(port)}`);
  }
  await sleep(PROBE_DELAY_MS);
  return waitPageUntil(port, deadline);
}

function headlessFlags(variant: UiBrowserBinary["variant"]): readonly string[] {
  if (variant === "headless-shell") {
    return [];
  }
  return ["--headless=new"];
}

function buildChromeArgs(params: {
  readonly browser: UiBrowserBinary;
  readonly height: number;
  readonly port: number;
  readonly profileDir: string;
  readonly width: number;
}): string[] {
  return [
    ...headlessFlags(params.browser.variant),
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${String(params.port)}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${params.profileDir}`,
    `--window-size=${String(params.width)},${String(params.height)}`,
    "about:blank",
  ];
}

async function removeProfileSafely(profileDir: string): Promise<boolean> {
  try {
    await rm(profileDir, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true });
    return true;
  } catch {
    return false;
  }
}

async function launchManagedBrowser(width: number, height: number): Promise<ManagedBrowser> {
  const browser = findBrowser();
  const port = await getFreePort();
  const profileDir = mkdtempSync(path.join(os.tmpdir(), "ui-prop-"));
  const proc = spawn(browser.bin, buildChromeArgs({ browser, height, port, profileDir, width }), { stdio: "ignore" });
  const wsUrl = await waitPageUntil(port, Date.now() + PAGE_TIMEOUT_MS);
  return {
    bin: browser.bin,
    close: async (): Promise<void> => {
      proc.kill("SIGKILL");
      await sleep(CLEANUP_DELAY_MS);
      await removeProfileSafely(profileDir);
    },
    wsUrl,
  };
}

export { launchManagedBrowser };
