import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(process.argv[2] ?? ".");
const fake = pathToFileURL(join(repo, ".verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs")).href;
const observation = pathToFileURL(join(here, "observe-insert.mjs")).href;
const users = { owner: [42, "owner"], alice: [2, "alice"], bob: [99, "bob"] };
const equalResponse = (r, status, json) => { assert.equal(r.status, status); assert.deepEqual(r.json, json); };

class Board {
  constructor(name, checkout) {
    this.name = name;
    this.checkout = checkout;
    this.dir = join(here, name);
    this.home = join(this.dir, "home");
    this.kitchen = join(this.home, "kitchen.db");
    this.board = join(this.home, "board.db");
    this.inserts = join(this.dir, "inserts.jsonl");
    this.sessions = {};
    mkdirSync(this.home, { recursive: true });
  }
  log(kind, data) {
    const line = JSON.stringify({ at: new Date().toISOString(), kind, data });
    appendFileSync(join(this.dir, "transcript.jsonl"), line + "\n");
  }
  async start(crash = false) {
    const child = spawn(process.execPath, ["--import", fake, "--import", observation,
      join(this.checkout, "modules/cli/lib/adapters/main.ts"), "board", "--port", "0",
      "--public-url", "https://board.example.test/"], {
      cwd: this.checkout, env: { ...process.env, TKITCHEN_HOME: this.home,
        TKITCHEN_GITHUB_CLIENT_ID: "verify-client", TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret",
        TKITCHEN_BOARD_OWNER_GITHUB_ID: "42", FAKE_GITHUB_USERS: JSON.stringify(users),
        FAKE_GITHUB_LOG: join(this.dir, "fake-github.log"), Q10_INSERT_LOG: this.inserts,
        Q10_EXIT_AFTER_INSERT: crash ? "1" : "" }, stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    this.closed = new Promise((r) => child.once("close", (code, signal) => {
      this.log("closed", { code, signal }); r(code);
    }));
    this.log("launch", { pid: child.pid, checkout: this.checkout, crash });
    const server = Promise.withResolvers();
    let lines = "";
    child.stdout.on("data", (chunk) => {
      appendFileSync(join(this.dir, "board.log"), chunk);
      lines += chunk;
      const m = /board at (http:\/\/[^\s]+)/.exec(lines);
      if (m) server.resolve(m[1].replace(/\/$/, ""));
    });
    child.stderr.on("data", (chunk) => appendFileSync(join(this.dir, "board.log"), chunk));
    child.once("error", server.reject);
    child.once("exit", (code) => server.reject(new Error("board exited during startup: " + code)));
    const timer = setTimeout(() => server.reject(new Error("startup timeout")), 8000);
    try { this.base = await server.promise; } finally { clearTimeout(timer); }
  }
  async stop() {
    if (!this.child) return;
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill();
    await this.closed;
    this.child = null;
  }
  async call(who, method, path, body, cookie) {
    const start = Date.now();
    const res = await fetch(this.base + path, { method, redirect: "manual", signal: AbortSignal.timeout(12000),
      headers: { cookie: cookie ?? this.sessions[who] ?? "", ...(body && {"content-type": "application/json"}) },
      body: body ? JSON.stringify(body) : undefined });
    const raw = await res.text();
    const json = res.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : null;
    const result = { status: res.status, json, headers: res.headers };
    this.log("HTTP", { who, method, path: path.split("?")[0], body, status: result.status, json,
      elapsedMs: Date.now() - start });
    return result;
  }
  async signIn(who) {
    const auth = await this.call(who, "GET", "/v1/auth/github?returnTo=/");
    assert.equal(auth.status, 302);
    const url = new URL(auth.headers.get("location"));
    const cb = await this.call(who, "GET", "/v1/auth/github/callback?" +
      new URLSearchParams({ code: who, state: url.searchParams.get("state") }), undefined,
      auth.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "));
    assert.equal(cb.status, 302);
    this.sessions[who] = cb.headers.getSetCookie().find((c) => c.startsWith("tkitchen_session=")).split(";")[0];
    assert.equal((await this.call(who, "GET", "/v1/me")).json.user.id, "github:" + users[who][0]);
  }
  async createCard(title) {
    const r = await this.call("owner", "POST", "/v1/cards", { title });
    assert.equal(r.status, 201);
    return r.json.card.id;
  }
  async share(card) {
    const invite = await this.call("owner", "POST", "/v1/cards/" + card + "/invite");
    assert.ok(invite.json.token);
    assert.equal((await this.call("alice", "POST", "/v1/invites/" + invite.json.token + "/redeem")).status, 200);
  }
  async post(card, text, orderSlip) {
    return this.call("owner", "POST", "/v1/cards/" + card + "/messages", { text, orderSlip });
  }
  retry(who, card, entry, method = "POST") {
    return this.call(who, method, "/v1/cards/" + card + "/messages/" + entry + "/waiter-retry");
  }
  query(path, sql) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  snapshot() { return {
    letters: this.query(this.board, "SELECT * FROM waiter_delivery ORDER BY entry_id"),
    messages: this.query(this.board, "SELECT * FROM messages ORDER BY id"),
    events: this.query(this.kitchen, "SELECT * FROM event ORDER BY seq"),
  }; }
  entry(id) { return this.snapshot().letters.find((r) => r.entry_id === id); }
  lockWriter() {
    const writer = new DatabaseSync(this.kitchen);
    writer.exec("BEGIN IMMEDIATE");
    this.log("lock", { kind: "BEGIN IMMEDIATE" });
    return () => { writer.exec("ROLLBACK"); writer.close(); this.log("unlock", { kind:"ROLLBACK" }); };
  }
  observations() {
    return readFileSync(this.inserts, "utf8").trim().split("\n").map(JSON.parse);
  }
}
async function wait(ms, probe) {
  const until = Date.now() + ms;
  let value;
  do {
    value = probe();
    if (value) return value;
    await delay(50);
  } while (Date.now() < until);
  return value;
}
async function until(target) { await delay(Math.max(0, target - Date.now())); }
function pingId(card, entry) {
  return createHash("sha256").update("board-waiter\0" + card + "\0" + entry).digest("hex");
}
async function sustained(name, checkout, baseline = false) {
  const b = new Board(name, checkout);
  let unlock;
  try {
    await b.start();
    for (const who of Object.keys(users)) await b.signIn(who);
    const card = await b.createCard("Hold the kitchen writer lock");
    await b.share(card);
    const otherCard = await b.createCard("Other card");
    const otherPost = await b.post(otherCard, "ordinary", "other-slip-01");
    const plain = await b.post(card, "ordinary", "plain-slip-01");
    unlock = b.lockWriter();
    const p = await b.post(card, "@waiter locked", "locked-slip-01");
    assert.equal(p.status, 201);
    const id = p.json.message.id;
    const first = b.observations()[0].at;
    const key = pingId(card, id);
    if (!baseline) {
      const before = b.snapshot();
      equalResponse(await b.retry("alice", card, id), 409, { ok:false, error:"not retryable" });
      assert.deepEqual(b.snapshot(), before);
    }
    await until(first + 19000);
    const at19s = b.snapshot();
    b.log("checkpoint-about-15s-deadline-plus-4s", at19s);
    const terminal = await wait(24000, () => b.entry(id)?.status === "failed" && b.snapshot());
    const held = terminal || b.snapshot();
    const elapsedMs = Date.now() - first;
    b.log("under-lock-result", { elapsedMs, held, observed: b.observations() });
    assert.equal(held.events.length, 0);
    const row = held.letters.find((l) => l.entry_id === id);
    if (baseline) {
      assert.equal(row.status, "pending");
      const retry = await b.retry("alice", card, id);
      assert.notEqual(retry.status, 202);
      console.log(JSON.stringify({ name, elapsedMs, row, retryStatus: retry.status }));
      return;
    }
    assert.equal(row.status, "failed");
    assert.equal(row.attempts, 5);
    assert.equal(b.observations().filter((o) => o.kind === "insert-error").length, 5);
    equalResponse(await b.retry("bob", card, id), 403, { ok:false, error:"forbidden" });
    equalResponse(await b.retry("alice", card, plain.json.message.id), 409, { ok:false, error:"not retryable" });
    equalResponse(await b.retry("alice", card, otherPost.json.message.id), 409, { ok:false, error:"not retryable" });
    equalResponse(await b.retry("alice", card, "entry-unknown-1"), 409, { ok:false, error:"not retryable" });
    equalResponse(await b.retry("alice", card, id, "GET"), 405, { ok:false, error:"method not allowed" });
    assert.deepEqual(b.snapshot(), held);
    unlock(); unlock = null;
    equalResponse(await b.retry("alice", card, id), 202, { ok:true, status:"sending" });
    const delivered = b.snapshot();
    assert.deepEqual(delivered.messages, held.messages);
    assert.deepEqual(delivered.events.map((r) => [r.id, r.source]), [[key, "board"]]);
    assert.equal(b.entry(id).status, "delivered");
    assert.equal(b.entry(id).attempts, 0);
    equalResponse(await b.retry("alice", card, id), 409, { ok:false, error:"not retryable" });
    assert.deepEqual(b.snapshot(), delivered);
    assert.equal((await b.call("owner", "DELETE", "/v1/cards/" + card)).status, 200);
    equalResponse(await b.retry("alice", card, id), 404, { ok:false, error:"card not found" });
    assert.deepEqual(b.snapshot(), delivered);
    const result = { name, first: new Date(first).toISOString(), elapsedMs, at19s: at19s.letters.find((l) => l.entry_id === id),
      underLock: row, delivered: b.entry(id), key, rejections: "unchanged" };
    b.log("result", result);
    console.log(JSON.stringify(result));
  } finally { try { unlock?.(); } finally { await b.stop(); } }
}
async function crashThenLock() {
  const b = new Board("crash-then-lock", repo);
  let unlock;
  try {
    await b.start(true);
    await b.signIn("owner");
    const card = await b.createCard("Crash after the Kitchen commit");
    await assert.rejects(b.post(card, "@waiter crash", "crash-slip-01"));
    assert.equal(await b.closed, 86);
    const afterExit = b.snapshot();
    b.log("abrupt-exit-state", afterExit);
    assert.equal(afterExit.events.length, 1);
    const id = afterExit.messages[0].id;
    assert.equal(afterExit.events[0].id, pingId(card, id));
    assert.equal(b.entry(id).status, "pending");
    assert.equal(b.entry(id).attempts, 0);
    unlock = b.lockWriter();
    await b.start();
    const delivered = await wait(44000, () => b.entry(id)?.status === "delivered" && b.snapshot());
    assert.ok(delivered);
    assert.deepEqual(delivered.events, afterExit.events);
    assert.equal(b.entry(id).attempts, 5);
    const result = { name:b.name, delivered:b.entry(id), key:delivered.events[0].id,
      insertErrors:b.observations().filter((o) => o.kind === "insert-error").length,
      stillUnderLock:true };
    b.log("result", result);
    console.log(JSON.stringify(result));
  } finally { try { unlock?.(); } finally { await b.stop(); } }
}

const runs = await Promise.allSettled([
  sustained("treatment", repo), sustained("baseline", join(here,"parent"), true), crashThenLock(),
]);
for (const run of runs) if (run.status === "rejected") { process.exitCode = 1; console.error(run.reason); }
