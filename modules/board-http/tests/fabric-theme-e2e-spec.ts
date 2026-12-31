import { rm } from "node:fs/promises";
import { sleep } from "./headless-browser.ts";

export const RM_MAX_RETRIES = 10;
export const RM_RETRY_DELAY_MS = 100;
export const FABRIC_E2E_PORT = 8796;
export const FABRIC_WAIT_STEP_MS = 350;
export const FABRIC_WAIT_TIMEOUT_MS = 25_000;
export const FABRIC_VIEWPORT_WIDTH = 1360;
export const FABRIC_VIEWPORT_HEIGHT = 900;
export const ZERO_BYTES = 0;
export const EXIT_SUCCESS = 0;
export const CHILD_WAIT_STEP_MS = 50;
export const WRANGLER_STOP_TIMEOUT_MS = 5000;

export function buildWranglerCommand(persistDir: string): { readonly args: string[]; readonly cmd: string } {
  const port = String(FABRIC_E2E_PORT);
  const flags = `--port ${port} --ip 127.0.0.1 --persist-to ${persistDir} --show-interactive-dev-session=false`;
  if (process.platform === "win32") {
    return { args: ["/d", "/s", "/c", `npx wrangler dev ${flags}`], cmd: "cmd.exe" };
  }
  return {
    args: [
      "wrangler",
      "dev",
      "--port",
      port,
      "--ip",
      "127.0.0.1",
      "--persist-to",
      persistDir,
      "--show-interactive-dev-session=false",
    ],
    cmd: "npx",
  };
}

export async function removeDirQuietly(dir: string): Promise<boolean> {
  try {
    await rm(dir, { force: true, maxRetries: RM_MAX_RETRIES, recursive: true, retryDelay: RM_RETRY_DELAY_MS });
    return true;
  } catch {
    return false;
  }
}

export async function waitUntilCondition(check: () => boolean, deadline: number): Promise<boolean> {
  if (check()) {
    return true;
  }
  if (Date.now() >= deadline) {
    return false;
  }
  await sleep(CHILD_WAIT_STEP_MS);
  return waitUntilCondition(check, deadline);
}

export const READ_FABRIC_PARITY_EXPR = `(() => {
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

export const WAIT_PROJECTIONS_IFRAME_EXPR = `(() => {
  const frame = document.querySelector('iframe[data-testid="card-projections-frame"]');
  const idoc = frame ? frame.contentDocument : null;
  return idoc !== null && idoc.querySelector(".workspace") !== null && idoc.querySelector(".topbar") !== null;
})()`;

export const WAIT_BOTH_DARK_EXPR = `(() => {
  const frame = document.querySelector('iframe[data-testid="card-projections-frame"]');
  const idoc = frame ? frame.contentDocument : null;
  return document.documentElement.dataset.theme === "dark" && idoc !== null && idoc.documentElement.dataset.theme === "dark";
})()`;

export const FABRIC_DOM_READY_SCRIPT = `(() => {
  document.addEventListener("DOMContentLoaded", () => {
    window.__domReadyTheme = {
      bodyBg: getComputedStyle(document.body).backgroundColor,
      dataTheme: document.documentElement.dataset.theme ?? null,
      hasDarkClass: document.documentElement.classList.contains("dark"),
    };
  });
})()`;

export const FABRIC_PROBE_SPEC = {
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
