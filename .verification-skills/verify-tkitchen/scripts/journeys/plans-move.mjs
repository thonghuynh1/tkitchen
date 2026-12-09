import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const stamp = process.env.VT_STAMP ?? new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const run = resolve(process.argv[2] ?? join(repo, ".verification-evidence/verify-tkitchen", `${stamp}-plans-move`));
assert(!existsSync(run), `Use a fresh run directory: ${run}`);
let ancestor = dirname(run);
while (!existsSync(ancestor)) ancestor = dirname(ancestor);
const realHome = join(homedir(), ".tkitchen");
const physicalHome = existsSync(realHome) ? realpathSync(realHome) : realHome;
for (const [home, candidate] of [
  [realHome, run],
  [physicalHome, join(realpathSync(ancestor), relative(ancestor, run))],
]) {
  const rel = relative(home, candidate);
  assert(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel), "Run must be outside the real kitchen home");
}
const home = join(run, "home");
const temp = join(run, "temp");
mkdirSync(home, { recursive: true });
mkdirSync(temp);
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(TKITCHEN_|TK_|WORK_ID$|NODE_OPTIONS$|DST_|TMP$|TEMP$|TMPDIR$)/i.test(key),
  ),
);
Object.assign(env, { TKITCHEN_HOME: home, TMP: temp, TEMP: temp, TMPDIR: temp });
const cli = join(repo, "modules/cli/lib/adapters/main.ts");
const vitest = join(repo, "node_modules/vitest/vitest.mjs");
const log = (line) => appendFileSync(join(run, "transcript.log"), `${line}\n`);
const checks = [];
function check(status, id, description) {
  const line = `${status} ${id} ${description}`;
  checks.push(status);
  appendFileSync(join(run, "checks.log"), `${line}\n`);
  console.log(line);
}

function command(exe, args) {
  const result = spawnSync(exe, args, { cwd: repo, env, windowsHide: true, timeout: 60_000, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}`;
  return {
    ...result,
    output,
    record: `$ ${JSON.stringify([exe, ...args])}\n${output}\n[exit ${result.status}; signal ${result.signal}]`,
  };
}

// Observe only sockets owned by the real board process. Do not scan ports.
function internalPort(pid, publicPort) {
  const windows = process.platform === "win32";
  const result = windows
    ? command("netstat.exe", ["-ano", "-p", "tcp"])
    : command("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"]);
  assert.equal(result.status, 0, result.error ?? result.stderr);
  const endpoints = result.stdout.split(/\r?\n/).flatMap((line) => {
    if (!windows) return line.startsWith("n") ? [line.slice(1)] : [];
    const [protocol, local, , state, owner] = line.trim().split(/\s+/);
    return protocol === "TCP" && state === "LISTENING" && owner === String(pid) ? [local] : [];
  });
  log(`board pid ${pid} listening endpoints: ${JSON.stringify(endpoints)}`);
  assert.equal(endpoints.length, 2);
  assert(endpoints.includes(`127.0.0.1:${publicPort}`));
  const internal = endpoints.find((endpoint) => endpoint !== `127.0.0.1:${publicPort}`);
  assert.match(internal, /^127\.0\.0\.1:\d+$/);
  return internal;
}

async function boardDrive() {
  const args = [
    "--import",
    pathToFileURL(join(here, "../fake-github-fetch.mjs")).href,
    cli,
    "board",
    "--host",
    "127.0.0.1",
    "--port",
    "0",
  ];
  const board = spawn(process.execPath, args, {
    cwd: repo,
    env: {
      ...env,
      TKITCHEN_GITHUB_CLIENT_ID: "verify-client",
      TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret",
      TKITCHEN_BOARD_OWNER_GITHUB_ID: "42",
      FAKE_GITHUB_USERS: '{"owner":[42,"owner"]}',
      FAKE_GITHUB_LOG: join(run, "fake-github.log"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const closed = once(board, "close").catch((error) => [null, String(error)]);
  const boardLog = join(run, "board.log");
  log(`$ ${JSON.stringify([process.execPath, ...args])}; pid ${board.pid}; TKITCHEN_HOME=${home}`);
  let stdout = "";
  board.stdout.on("data", (chunk) => {
    stdout += chunk;
    appendFileSync(boardLog, chunk);
  });
  board.stderr.on("data", (chunk) => appendFileSync(boardLog, chunk));
  const jar = new Map();
  async function request(url, path, method = "GET", body) {
    const response = await fetch(url + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
      headers: { cookie: [...jar.values()].join("; "), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";")[0];
      jar.set(pair.split("=")[0], pair);
    }
    const text = await response.text();
    log(
      `> ${method} ${url}${path.split("?")[0]} ${body === undefined ? "" : JSON.stringify(body)}\n< ${response.status} ${text}`,
    );
    return { status: response.status, location: response.headers.get("location"), text };
  }
  try {
    let base;
    for (let i = 0; i < 300 && board.exitCode === null && board.pid !== undefined; i++) {
      base = /board at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)?.[1];
      if (base) break;
      await sleep(50);
    }
    assert(base, "Board did not start; see board.log (run pnpm build:web first)");
    const local = `http://${internalPort(board.pid, new URL(base).port)}`;
    const route = "/v1/tk/plans/verify-plan-0001/plan/load";
    assert.equal((await request(base, route)).status, 404);
    assert.equal((await request(local, route)).status, 401);
    const denied = command(process.execPath, [
      cli,
      "plan",
      "load",
      "--url",
      local,
      "--plan-id",
      "verify-plan-0001",
      "--token",
      "invalid-verification-token",
    ]);
    log(denied.record);
    assert.equal(denied.status, 1);
    assert.deepEqual(JSON.parse(denied.stdout), { ok: false, error: "unauthorized" });
    check("PASS", "P1", "CLI: loopback-only listener, board 404 / internal 401, real plan load rejects invalid token");

    const auth = await request(base, "/v1/auth/github");
    assert.equal(auth.status, 302);
    const state = new URL(auth.location).searchParams.get("state");
    assert.equal(
      (await request(base, `/v1/auth/github/callback?code=owner&state=${encodeURIComponent(state)}`)).status,
      302,
    );
    const created = await request(base, "/v1/cards", "POST", { title: "Plans move" });
    assert.equal(created.status, 201);
    const { card } = JSON.parse(created.text);
    const messages = `/v1/cards/${card.id}/messages`;
    const ping = await request(base, messages, "POST", {
      text: "@waiter plan this card",
      orderSlip: "plans-move-verification",
    });
    assert.equal(ping.status, 201);
    const entry = JSON.parse(ping.text).message.id;
    let label;
    for (let i = 0; i < 100; i++) {
      const list = await request(base, messages);
      assert.equal(list.status, 200);
      label = JSON.parse(list.text).messages.find((message) => message.id === entry)?.waiter;
      if (label?.status === "not_answered") break;
      await sleep(100);
    }
    assert.equal(label?.status, "not_answered");
    assert.equal(label.reason, "no waiter on this host");
    const db = new DatabaseSync(join(home, "kitchen.db"), { readOnly: true });
    try {
      const counts = db
        .prepare(
          "SELECT (SELECT count(*) FROM plan) AS plans, (SELECT count(*) FROM plan_work) AS work, (SELECT count(*) FROM plan_run) AS runs",
        )
        .get();
      log(`read-only kitchen counts: ${JSON.stringify(counts)}`);
      assert.deepEqual({ ...counts }, { plans: 0, work: 0, runs: 0 });
    } finally {
      db.close();
    }
    check("PASS", "P1", "CLI: card and @waiter work; no plan/work/run created, no-model ping visibly not answered");
  } finally {
    if (board.exitCode === null && board.signalCode === null && board.pid !== undefined) board.kill();
    log(`board pid ${board.pid} closed: ${JSON.stringify(await closed)}`);
  }
}

function integration(id, label, ...filters) {
  const file = `${id.toLowerCase()}-integration.log`;
  const result = command(process.execPath, [vitest, "run", "--reporter=verbose", ...filters]);
  writeFileSync(join(run, file), `${result.record}\n`);
  check(
    result.status === 0 && /Tests\s+\d+ passed/.test(result.output) ? "PASS" : "FAIL",
    id,
    `integration: ${label} (${file})`,
  );
}

try {
  await boardDrive();
} catch (error) {
  log(String(error.stack ?? error));
  check("FAIL", "P1", "CLI: board probe failed; see transcript.log and board.log");
}
check(
  "BLOCKED",
  "P1",
  "CLI: no board plan-open surface and no offline scripted judge; no first work row or run token for authenticated verbs",
);
check(
  "BLOCKED",
  "P2",
  "CLI: no planner save or verifier run; owner approval/hand-over also have no CLI/public board action",
);
check("BLOCKED", "P3", "CLI: no active worker to kill/finish or add a question to, nor a scripted judge to observe");
check(
  "BLOCKED",
  "P4",
  "CLI: no live/pre-crash runs, dispatcher Triggers or committed plan moves to restart, race, replay or compare readers against",
);
integration(
  "P1",
  "real worker CLI against a fixture loopback listener; HTTP scope, work lifecycle, and step routes",
  "modules/cli/tests/tk-cli.test.ts",
  "modules/board-http/tests/tk-server.test.ts",
);
integration(
  "P2",
  "mechanical transitions and Waiter notes; composed board wiring with injected launcher/judge",
  "modules/router/tests/plan-router.test.ts",
  "modules/cli/tests/board-plans-wiring.test.ts",
);
integration(
  "P3",
  "dispatcher kill/concern and router escalation, question window, JudgeRouter handoff",
  "modules/dispatcher/tests/dispatcher.test.ts",
  "modules/router/tests",
  "modules/judge/tests/plan-moves-outbox.test.ts",
);
integration(
  "P4",
  "startup sweep, overlapping rounds/cap, judge outbox replay and git-only store readers",
  "modules/dispatcher/tests/dispatcher.test.ts",
  "modules/judge/tests/plan-moves-outbox.test.ts",
  "modules/triggers/tests/dispatcher-trigger.test.ts",
);

const summary = `SUMMARY plans-move: ${checks.filter((s) => s === "PASS").length} passed, ${checks.filter((s) => s === "FAIL").length} failed, ${checks.filter((s) => s === "BLOCKED").length} CLI blocks (${run})`;
appendFileSync(join(run, "checks.log"), `${summary}\n`);
console.log(summary);
process.exitCode = checks.includes("FAIL") ? 1 : 0;
