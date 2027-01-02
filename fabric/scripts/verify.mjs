import { mkdirSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { env } from "node:process";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { spawn } from "node:child_process";
import { verifyMemoryModeC2 } from "./verify-memory.mjs";

const FABRIC_ROOT = path.resolve(import.meta.dirname, "..");
const PERSIST_REL = `.wrangler/verify-state-${String(Date.now())}`;
const PERSIST_DIR = path.join(FABRIC_ROOT, PERSIST_REL);
mkdirSync(PERSIST_DIR, { recursive: true });
const PORT = 8794;
const BASE = `http://127.0.0.1:${String(PORT)}`;
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const WAIT_STEP_MS = 350;
const WAIT_TIMEOUT_MS = 25_000;
const FIRST = 0;
const ONE = 1;

const SAMPLE_SPEC = {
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
    prompt: "Verify Dynamic Fabric Projections sub-app end to end.",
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

function wranglerCommand() {
  if (process.platform === "win32") {
    return {
      args: [
        "/d",
        "/s",
        "/c",
        `npx wrangler dev --port ${String(PORT)} --ip 127.0.0.1 --persist-to ${PERSIST_REL} --var AINHO_LOCAL_API: --show-interactive-dev-session=false`,
      ],
      cmd: "cmd.exe",
    };
  }
  return {
    args: [
      "wrangler",
      "dev",
      "--port",
      String(PORT),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      PERSIST_REL,
      "--var",
      "AINHO_LOCAL_API:",
      "--show-interactive-dev-session=false",
    ],
    cmd: "npx",
  };
}

function startWrangler() {
  const spec = wranglerCommand();
  const child = spawn(spec.cmd, spec.args, {
    cwd: FABRIC_ROOT,
    env: { ...env, CI: "true", WRANGLER_HIDE_BANNER: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });
  return { child, getLogs: () => logs };
}

function stopChild(child) {
  if (child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32" && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    return;
  }
  child.kill("SIGTERM");
}

async function waitReady(startedAt, getLogs) {
  try {
    const res = await fetch(`${BASE}/_kernel/health`);
    if (res.ok) {
      return await res.json();
    }
  } catch {
    if (Date.now() - startedAt >= WAIT_TIMEOUT_MS) {
      throw new Error(`Timed out waiting for dynamic fabric kernel\n${getLogs()}`);
    }
  }
  if (Date.now() - startedAt >= WAIT_TIMEOUT_MS) {
    throw new Error(`Timed out waiting for dynamic fabric kernel\n${getLogs()}`);
  }
  await setTimeout(WAIT_STEP_MS);
  return waitReady(startedAt, getLogs);
}

async function fetchJson(url, init) {
  const res = await fetch(url, init);
  const body = await res.json();
  return { body, status: res.status };
}

async function publishFiles(mount, files, note) {
  return fetchJson(`${BASE}/_kernel/publish`, {
    body: JSON.stringify({ author: "verify", files, mount, note }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

async function publish(mount, code, note) {
  return publishFiles(mount, { "index.js": code }, note);
}

async function verifyGates() {
  const brokenWorks =
    'import { DurableObject } from "cloudflare:workers"; export class App extends DurableObject { fetch() { return new Response("boom", { status: 500 }); } }';
  const rej1 = await publish("/projections", brokenWorks, "broken");
  assert.equal(rej1.status, HTTP_UNPROCESSABLE);
  assert.equal(rej1.body.gate.gate, "works");

  const leakyClosed =
    'import { DurableObject } from "cloudflare:workers"; export class App extends DurableObject { fetch() { return Response.json({ ok: true }); } }';
  const rej2 = await publish("/", leakyClosed, "leaky");
  assert.equal(rej2.status, HTTP_UNPROCESSABLE);
  assert.equal(rej2.body.gate.gate, "closed");
}

async function verifyHotSwap(boardFiles, cardKey) {
  const boardV2 = boardFiles["index.js"].replace('const EDITION = "v1-board";', 'const EDITION = "v2-hot-swapped";');
  const pubV2 = await publishFiles("/", { ...boardFiles, "index.js": boardV2 }, "v2 hot swap");
  assert.equal(pubV2.status, HTTP_OK);
  assert.equal(pubV2.body.clonedLiveDb, true);
  const healthV2 = await fetchJson(`${BASE}/v1/health`);
  assert.equal(healthV2.body.edition, "v2-hot-swapped");
  const cardsV2 = await fetchJson(`${BASE}/v1/cards`);
  assert.equal(cardsV2.body.cards[FIRST].id, cardKey);
  return pubV2.body.deployMs;
}

async function verifyRollback(v1Version, cardKey) {
  const rb = await fetchJson(`${BASE}/_kernel/rollback`, {
    body: JSON.stringify({ mount: "/", version: v1Version }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(rb.body.ok, true);
  const healthBack = await fetchJson(`${BASE}/v1/health`);
  assert.equal(healthBack.body.edition, "v1-board");
  const cardsBack = await fetchJson(`${BASE}/v1/cards`);
  assert.equal(cardsBack.body.cards[FIRST].id, cardKey);
  return rb.body.rollbackMs;
}

async function seedBoardAndPlan() {
  const created = await fetchJson(`${BASE}/v1/cards`, {
    body: JSON.stringify({ column: "doing", title: "fabric-probe card" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(created.body.ok, true);
  const pubPlan = await fetchJson(`${BASE}/api/plans/fabric-probe/publish`, {
    body: JSON.stringify({ spec: SAMPLE_SPEC }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  assert.equal(pubPlan.status, HTTP_OK);
  const indexRes = await fetchJson(`${BASE}/api/plans/index`);
  assert.equal(indexRes.body.items.length, ONE);
  return created.body.card.id;
}

async function loadAppBundle(entryFile, helperFile) {
  const [indexJs, helperJs] = await Promise.all([
    readFile(path.join(FABRIC_ROOT, "apps", entryFile), "utf8"),
    readFile(path.join(FABRIC_ROOT, "apps", helperFile), "utf8"),
  ]);
  return { [helperFile]: helperJs, "index.js": indexJs };
}

async function publishInitialApps() {
  const boardFiles = await loadAppBundle("board.js", "board-helpers.js");
  const projFiles = await loadAppBundle("projections.js", "projections-helpers.js");
  const pubBoard = await publishFiles("/", boardFiles, "board v1");
  assert.equal(pubBoard.status, HTTP_OK);
  const pubProj = await publishFiles("/projections", projFiles, "projections v1");
  assert.equal(pubProj.status, HTTP_OK);
  return { boardFiles, boardVersion: pubBoard.body.version };
}

async function runSuite() {
  const initial = await publishInitialApps();
  const cardKey = await seedBoardAndPlan();
  await verifyGates();
  await verifyMemoryModeC2({ baseUrl: BASE, fabricRoot: FABRIC_ROOT, fetchJson, publishFiles });
  const swapMs = await verifyHotSwap(initial.boardFiles, cardKey);
  const rbMs = await verifyRollback(initial.boardVersion, cardKey);
  console.log(
    `FABRIC VERIFY: PASS (hot-swap ${String(swapMs)}ms, rollback ${String(rbMs)}ms, card ${cardKey} preserved, /memory Mode C2 verified)`,
  );
}

const server = startWrangler();
try {
  const health = await waitReady(Date.now(), server.getLogs);
  assert.equal(health.ok, true);
  await runSuite();
} finally {
  stopChild(server.child);
  await setTimeout(WAIT_STEP_MS);
  try {
    rmSync(PERSIST_DIR, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
  } catch {
    console.warn(`Note: verify temp dir left for next cleanup: ${PERSIST_REL}`);
  }
}
