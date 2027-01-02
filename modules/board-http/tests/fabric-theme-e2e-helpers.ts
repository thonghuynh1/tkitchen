import {
  EXIT_SUCCESS,
  FABRIC_DOM_READY_SCRIPT,
  FABRIC_E2E_PORT,
  FABRIC_PROBE_SPEC,
  FABRIC_VIEWPORT_HEIGHT,
  FABRIC_VIEWPORT_WIDTH,
  FABRIC_WAIT_STEP_MS,
  FABRIC_WAIT_TIMEOUT_MS,
  READ_FABRIC_PARITY_EXPR,
  WAIT_BOTH_DARK_EXPR,
  WAIT_PROJECTIONS_IFRAME_EXPR,
  WRANGLER_STOP_TIMEOUT_MS,
  ZERO_BYTES,
  buildWranglerCommand,
  removeDirQuietly,
  waitUntilCondition,
} from "./fabric-theme-e2e-spec.ts";
import { launchHeadlessBrowser, sleep } from "./headless-browser.ts";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import type { BrowserPage } from "./headless-browser.ts";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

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
  const appsDir = path.resolve(REPO_ROOT, "fabric", "apps");
  const [indexJs, helperJs] = await Promise.all([
    readFile(path.join(appsDir, input.entryFile), "utf8"),
    readFile(path.join(appsDir, input.helperFile), "utf8"),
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
  await runAssetScript(path.resolve(REPO_ROOT, "fabric", "scripts", "sync-assets.mjs"));
  await stat(path.resolve(REPO_ROOT, "fabric", "public", "board", "index.html"));
  await stat(path.resolve(REPO_ROOT, "fabric", "public", "projections", "projections.html"));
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
  const child = spawn(spec.cmd, spec.args, {
    cwd: path.resolve(REPO_ROOT, "fabric"),
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  const persistDir = await mkdtemp(path.join(tmpdir(), "tkitchen-fabric-e2e-"));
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
  return path.resolve(REPO_ROOT, ".verification-evidence", "shared-ui-kit", fileName);
}

async function openFabricLightView(
  page: Readonly<BrowserPage>,
  baseUrl: string,
): Promise<{ readonly lightParity: unknown; readonly lightSaved: boolean }> {
  await page.setViewport(FABRIC_VIEWPORT_WIDTH, FABRIC_VIEWPORT_HEIGHT);
  await page.addInitScript(FABRIC_DOM_READY_SCRIPT);
  await page.navigate(`${baseUrl}/board?embed=1`);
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

export async function runFabricThemeParityTest(): Promise<{
  readonly darkParity: unknown;
  readonly domReadyTheme: unknown;
  readonly evidenceSaved: { readonly dark: boolean; readonly light: boolean };
  readonly lightParity: unknown;
  readonly reloadedParity: unknown;
}> {
  const fabric = await startFabricServer();
  const browser = await launchHeadlessBrowser();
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
    await browser.close();
    await fabric.close();
  }
}
