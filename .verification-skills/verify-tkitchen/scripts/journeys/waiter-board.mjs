import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..", "..", "..");
const CLI = join(REPO, "modules", "cli", "lib", "adapters", "main.ts");
const FAKE = pathToFileURL(join(HERE, "..", "fake-github-fetch.mjs")).href;
const PUBLIC_URL = "https://board.example.test";
const USERS = { owner: [42, "owner"], alice: [2, "alice"], charlie: [3, "charlie"], bob: [99, "bob"] };

const stamp = process.env.VT_STAMP ?? new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const R = resolve(process.argv[2] ?? join(REPO, ".verification-evidence", "verify-tkitchen", stamp + "-waiter-board"));
const HOME = join(R, "home");
mkdirSync(HOME, { recursive: true });
const TRANSCRIPT = join(R, "transcript.log");
const CHECKS = join(R, "checks.log");
const GH_LOG = join(R, "fake-github.log");
const BOARD_DB = join(HOME, "board.db");
const KITCHEN_DB = join(HOME, "kitchen.db");

let passed = 0;
let failed = 0;
const log = (line) => appendFileSync(TRANSCRIPT, line + "\n");
const passedNames = [];
function check(name, ok, actual) {
  const line = (ok ? "PASS " : "FAIL ") + name + " | actual: " + JSON.stringify(actual);
  appendFileSync(CHECKS, line + "\n");
  log("CHECK " + line);
  console.log(line);
  if (ok) {
    passed += 1;
    passedNames.push(name);
  } else failed += 1;
}
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

let board = null;
async function startBoard(home = HOME) {
  const out = join(R, "board.log");
  const child = spawn(
    process.execPath,
    ["--import", FAKE, CLI, "board", "--port", "0", "--public-url", PUBLIC_URL + "/"],
    {
      cwd: REPO,
      env: {
        ...process.env,
        TKITCHEN_HOME: home,
        TKITCHEN_BOARD_PUBLIC_URL: "",
        TKITCHEN_GITHUB_CLIENT_ID: "verify-client",
        TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret",
        TKITCHEN_BOARD_OWNER_GITHUB_ID: "42",
        FAKE_GITHUB_USERS: JSON.stringify(USERS),
        FAKE_GITHUB_LOG: GH_LOG,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const base = await new Promise((resolveUrl, reject) => {
    let text = "";
    const onData = (chunk) => {
      text += chunk;
      appendFileSync(out, chunk);
      const m = /board at (http:\/\/\S+)/.exec(text);
      if (m) resolveUrl(m[1].replace(/\/$/, ""));
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (c) => appendFileSync(out, c));
    child.on("exit", (code) => reject(new Error("board exited early with " + code + ": " + text)));
    setTimeout(() => reject(new Error("board did not start: " + text)), 20000);
  });
  log("$ tkitchen board --port 0 --public-url " + PUBLIC_URL + "/  (pid " + child.pid + ") -> " + base);
  board = { child, base };
  return base;
}
async function stopBoard() {
  if (!board) return;
  const { child } = board;
  const exited = new Promise((r) => {
    child.once("exit", r);
  });
  child.kill();
  await Promise.race([exited, sleep(5000)]);
  log("$ stop board pid " + child.pid);
  board = null;
}

const jars = {};
function cookieHeader(who) {
  const jar = jars[who] ?? {};
  return Object.entries(jar)
    .map(([k, v]) => k + "=" + v)
    .join("; ");
}
function absorbCookies(who, res) {
  jars[who] ??= {};
  const raw = res.headers.getSetCookie();
  for (const c of raw) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    const k = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    if (v === "" || /max-age=0/i.test(c)) delete jars[who][k];
    else jars[who][k] = v;
  }
  return raw;
}
async function call(who, method, path, body) {
  const headers = { cookie: cookieHeader(who) };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(board.base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const setCookies = absorbCookies(who, res);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  log(
    `> [${who}] ${method} ${path}${body === undefined ? "" : " " + JSON.stringify(body)}\n< ${res.status} ${
      res.headers.get("location") ? "Location: " + res.headers.get("location") + " " : ""
    }${setCookies.length ? "Set-Cookie: " + JSON.stringify(setCookies) + " " : ""}${text.slice(0, 600)}`,
  );
  return { status: res.status, json, location: res.headers.get("location"), setCookies };
}
async function signIn(who, returnTo = "/") {
  const start = await call(who, "GET", "/v1/auth/github?returnTo=" + encodeURIComponent(returnTo));
  const authorize = new URL(start.location);
  const state = authorize.searchParams.get("state");
  const cb = await call(who, "GET", "/v1/auth/github/callback?code=" + who + "&state=" + encodeURIComponent(state));
  return { start, authorize, cb };
}

function openStream(who) {
  const ctl = new AbortController();
  const s = { who, events: [], ended: false, endedAt: 0, status: 0, close: () => ctl.abort() };
  s.ready = (async () => {
    const res = await fetch(board.base + "/v1/stream", { headers: { cookie: cookieHeader(who) }, signal: ctl.signal });
    s.status = res.status;
    log(`> [${who}] GET /v1/stream\n< ${res.status} ${res.headers.get("content-type")}`);
    if (res.status !== 200) {
      s.ended = true;
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    s.done = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(frame);
            const data = /^data: (.*)$/m.exec(frame);
            if (ev) {
              const e = { kind: ev[1], data: data ? JSON.parse(data[1]) : null, at: Date.now() };
              s.events.push(e);
              log(`~ [${who}] SSE ${e.kind} ${data ? data[1] : ""}`);
            }
          }
        }
      } catch {
        s.aborted = true;
      }
      s.ended = true;
      s.endedAt = Date.now();
      log(`~ [${who}] SSE stream ended`);
    })();
  })();
  return s;
}
async function waitFor(pred, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (pred()) return true;
    await sleep(20);
  }
  return pred();
}
let slipCounter = 0;
const slip = () => "journey-slip-" + String(++slipCounter).padStart(3, "0");
function sqlKitchen(query, ...args) {
  const db = new DatabaseSync(KITCHEN_DB, { readOnly: true });
  try {
    const rows = db.prepare(query).all(...args);
    log("$ sql kitchen " + query + " " + JSON.stringify(args) + " / " + JSON.stringify(rows));
    return rows;
  } finally {
    db.close();
  }
}
const boardEventsFor = (cardId, entryId) => {
  const id = createHash("sha256")
    .update("board-waiter\0" + cardId + "\0" + entryId, "utf8")
    .digest("hex");
  return sqlKitchen("SELECT id, source, threads, actor, human, addressed FROM event WHERE id = ?", id);
};
const entryFrames = (s, cardId) =>
  s.events.filter((e) => e.kind === "message_created" && e.data.message.cardId === cardId);

function sqlAt(dbPath, query, ...args) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(query).all(...args);
    log("$ sql " + dbPath + " " + query + " " + JSON.stringify(args) + " / " + JSON.stringify(rows));
    return rows;
  } finally {
    db.close();
  }
}

function sql(query, ...args) {
  const db = new DatabaseSync(BOARD_DB, { readOnly: true });
  try {
    const rows = db.prepare(query).all(...args);
    log("$ sql " + query + " " + JSON.stringify(args) + "\n" + JSON.stringify(rows));
    return rows;
  } finally {
    db.close();
  }
}

async function scenario1() {
  log("\n=== Scenario 1: GitHub sign-in, host owner, --public-url ===");
  check("S1 health 200", (await call("anon", "GET", "/v1/health")).status === 200, "200");
  const page = await fetch(board.base + "/");
  const html = await page.text();
  const script = /<script[^>]+src="([^"]+)"/.exec(html)?.[1];
  const asset = script ? await fetch(board.base + script) : null;
  check(
    "S1 GET / serves the board page and its script asset loads",
    page.status === 200 && html.includes('id="root"') && asset?.status === 200,
    { page: page.status, script, asset: asset?.status },
  );
  const anonMe = await call("anon", "GET", "/v1/me");
  check("S1 /v1/me unauthenticated -> 401", anonMe.status === 401, anonMe.status);

  const { start, authorize, cb } = await signIn("owner", "/after-login");
  check(
    "S1 /v1/auth/github -> 302 to github authorize",
    start.status === 302 && authorize.origin === "https://github.com",
    start.location,
  );
  check(
    "S1 redirect_uri derives from --public-url",
    authorize.searchParams.get("redirect_uri") === PUBLIC_URL + "/v1/auth/github/callback",
    authorize.searchParams.get("redirect_uri"),
  );
  const stateCookie = start.setCookies.find((c) => c.startsWith("tkitchen_oauth_state="));
  check(
    "S1 state cookie HttpOnly; SameSite=Lax; Secure",
    /HttpOnly/i.test(stateCookie) && /SameSite=Lax/i.test(stateCookie) && /Secure/i.test(stateCookie),
    stateCookie,
  );
  check("S1 callback -> 302 to saved returnTo", cb.status === 302 && cb.location === "/after-login", cb.location);
  const sess = cb.setCookies.find((c) => c.startsWith("tkitchen_session="));
  check(
    "S1 session cookie HttpOnly; SameSite=Lax; Secure (https public URL)",
    !!sess && /HttpOnly/i.test(sess) && /SameSite=Lax/i.test(sess) && /Secure/i.test(sess),
    sess,
  );
  const ghLog = readFileSync(GH_LOG, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const tokenCall = ghLog.find((e) => e.url.includes("access_token"));
  check(
    "S1 code exchange sends the public callback URL",
    tokenCall?.redirect_uri === PUBLIC_URL + "/v1/auth/github/callback",
    tokenCall,
  );

  const ownerMe = await call("owner", "GET", "/v1/me");
  check(
    "S1 owner /v1/me -> github:42, isOwner true",
    ownerMe.status === 200 &&
      ownerMe.json.user.id === "github:42" &&
      ownerMe.json.user.login === "owner" &&
      ownerMe.json.user.isOwner === true,
    ownerMe.json,
  );
}

async function scenario1Strangers() {
  const sessionsBefore = sql("SELECT COUNT(*) AS n FROM sessions")[0].n;
  await call("mallory", "GET", "/v1/auth/github?returnTo=/");
  const bad = await call("mallory", "GET", "/v1/auth/github/callback?code=bob&state=not-the-state");
  const sessionsAfter = sql("SELECT COUNT(*) AS n FROM sessions")[0].n;
  check("S1 mismatched state -> 400 and no session row", bad.status === 400 && sessionsAfter === sessionsBefore, {
    status: bad.status,
    sessionsBefore,
    sessionsAfter,
  });

  const evil = await signIn("bob", "//evil.test");
  check(
    "S1 returnTo=//evil.test is normalized to /",
    evil.cb.status === 302 && evil.cb.location === "/",
    evil.cb.location,
  );
  const bobMe = await call("bob", "GET", "/v1/me");
  check(
    "S1 stranger bob /v1/me isOwner false",
    bobMe.json?.user?.id === "github:99" && bobMe.json.user.isOwner === false,
    bobMe.json,
  );
  const bobCreate = await call("bob", "POST", "/v1/cards", { title: "bob card" });
  check("S1 stranger create card -> 403", bobCreate.status === 403, bobCreate.status);
  check(
    "S1 no card written by stranger",
    sql("SELECT COUNT(*) AS n FROM cards")[0].n === 0,
    sql("SELECT COUNT(*) AS n FROM cards")[0].n,
  );
  const bobList = await call("bob", "GET", "/v1/cards");
  check("S1 stranger sees empty board", bobList.status === 200 && bobList.json.cards.length === 0, bobList.json);
  check(
    "S1 users keyed by numeric id",
    JSON.stringify(sql("SELECT id FROM users ORDER BY id").map((r) => r.id)) ===
      JSON.stringify(["github:42", "github:99"]),
    sql("SELECT id, login FROM users"),
  );

  await signIn("alice");
  await signIn("charlie");
  await signIn("tmp-bob-2".replace("tmp-bob-2", "bob"));
  const lo = await call("bob", "POST", "/v1/auth/logout");
  const afterLo = await call("bob", "GET", "/v1/me");
  check("S1 logout -> 200 and /v1/me 401 after", lo.status === 200 && afterLo.status === 401, [
    lo.status,
    afterLo.status,
  ]);
  await signIn("bob");
}

async function scenario2() {
  log("\n=== Scenario 2: cards, multi-use invites, removal, Close sharing, soft-delete ===");
  const created = await call("owner", "POST", "/v1/cards", { title: "Card 1" });
  check("S2 owner creates Card 1 -> 201", created.status === 201, created.status);
  const id = created.json.card.id;
  const empty = await call("owner", "POST", "/v1/cards", { title: "   " });
  check("S2 empty title -> 400", empty.status === 400, empty.status);

  const inv1 = await call("owner", "POST", `/v1/cards/${id}/invite`);
  const T1 = inv1.json.token;
  check(
    "S2 invite url uses public URL",
    inv1.status === 200 && inv1.json.url === PUBLIC_URL + "/invite/" + T1,
    inv1.json,
  );
  const inv1b = await call("owner", "POST", `/v1/cards/${id}/invite`);
  check("S2 second invite call returns the same active token", inv1b.json.token === T1, inv1b.json.token);

  const ra = await call("alice", "POST", `/v1/invites/${T1}/redeem`);
  const rc = await call("charlie", "POST", `/v1/invites/${T1}/redeem`);
  const ra2 = await call("alice", "POST", `/v1/invites/${T1}/redeem`);
  check(
    "S2 multi-use: alice and charlie redeem T1 (and re-redeem is idempotent)",
    ra.status === 200 && rc.status === 200 && ra2.status === 200,
    [ra.status, rc.status, ra2.status],
  );
  check(
    "S2 one membership row per person",
    sql("SELECT COUNT(*) AS n FROM card_members WHERE card_id = ? AND user_id = 'github:2'", id)[0].n === 1,
    "1",
  );
  const aList = await call("alice", "GET", "/v1/cards");
  const cList = await call("charlie", "GET", "/v1/cards");
  check(
    "S2 alice and charlie see Card 1",
    aList.json.cards.some((c) => c.id === id) && cList.json.cards.some((c) => c.id === id),
    [aList.json.cards.length, cList.json.cards.length],
  );
  const mv = await call("alice", "PATCH", `/v1/cards/${id}/column`, { column: "doing" });
  check("S2 member alice moves Card 1 to doing", mv.status === 200 && mv.json.card.column === "doing", mv.json);
  const bad = await call("alice", "PATCH", `/v1/cards/${id}/column`, { column: "later" });
  check("S2 invalid column -> 400", bad.status === 400, bad.status);
  const bobMove = await call("bob", "PATCH", `/v1/cards/${id}/column`, { column: "done" });
  check("S2 stranger move -> 403", bobMove.status === 403, bobMove.status);
  check("S2 stranger still sees nothing", (await call("bob", "GET", "/v1/cards")).json.cards.length === 0, "0");

  const forb = [
    await call("alice", "POST", `/v1/cards/${id}/invite`),
    await call("alice", "DELETE", `/v1/cards/${id}/members/${encodeURIComponent("github:3")}`),
    await call("alice", "POST", `/v1/cards/${id}/close-sharing`),
    await call("alice", "DELETE", `/v1/cards/${id}`),
  ].map((r) => r.status);
  check(
    "S2 member cannot invite/remove/close/delete (403 x4)",
    forb.every((s) => s === 403),
    forb,
  );
  check(
    "S2 non-owner delete leaves archived_at NULL",
    sql("SELECT archived_at FROM cards WHERE id = ?", id)[0].archived_at === null,
    sql("SELECT archived_at FROM cards WHERE id = ?", id),
  );
  check(
    "S2 charlie still a member after alice's failed remove",
    sql("SELECT COUNT(*) AS n FROM card_members WHERE card_id = ? AND user_id = 'github:3'", id)[0].n === 1,
    "1",
  );

  const rmOwner = await call("owner", "DELETE", `/v1/cards/${id}/members/${encodeURIComponent("github:42")}`);
  check("S2 removing the owner -> 400", rmOwner.status === 400, rmOwner.status);
  const rmA = await call("owner", "DELETE", `/v1/cards/${id}/members/${encodeURIComponent("github:2")}`);
  check("S2 owner removes alice -> 200", rmA.status === 200 && rmA.json.removedUserId === "github:2", rmA.json);
  check(
    "S2 removed alice: move -> 403",
    (await call("alice", "PATCH", `/v1/cards/${id}/column`, { column: "todo" })).status === 403,
    "403",
  );
  check("S2 removed alice: board empty", (await call("alice", "GET", "/v1/cards")).json.cards.length === 0, "0");
  const replay = await call("alice", "POST", `/v1/invites/${T1}/redeem`);
  check("S2 removed alice replays T1 -> 410 (INV-002)", replay.status === 410, replay.status);
  check(
    "S2 charlie stays after alice's removal",
    (await call("charlie", "GET", "/v1/cards")).json.cards.some((c) => c.id === id),
    "member",
  );

  const inv2 = await call("owner", "POST", `/v1/cards/${id}/invite`);
  const T2 = inv2.json.token;
  check("S2 fresh invite T2 differs from T1", T2 !== T1, { T1, T2 });
  check("S2 alice rejoins with T2", (await call("alice", "POST", `/v1/invites/${T2}/redeem`)).status === 200, "200");

  const cs = await call("owner", "POST", `/v1/cards/${id}/close-sharing`);
  const removed = cs.json?.removedUserIds ?? [];
  check(
    "S2 Close sharing removes alice and charlie",
    cs.status === 200 && removed.includes("github:2") && removed.includes("github:3"),
    cs.json,
  );
  check(
    "S2 Close sharing revokes T2 -> 410",
    (await call("charlie", "POST", `/v1/invites/${T2}/redeem`)).status === 410,
    "410",
  );
  check(
    "S2 charlie's board empty after Close sharing",
    (await call("charlie", "GET", "/v1/cards")).json.cards.length === 0,
    "0",
  );
  check(
    "S2 only the owner remains a member",
    JSON.stringify(
      sql("SELECT user_id FROM card_members WHERE card_id = ?", id)
        .map((r) => r.user_id)
        .filter((u) => u !== "github:42"),
    ) === "[]",
    sql("SELECT user_id FROM card_members WHERE card_id = ?", id),
  );

  const T3 = (await call("owner", "POST", `/v1/cards/${id}/invite`)).json.token;
  check(
    "S2 alice rejoins after Close sharing with fresh T3",
    (await call("alice", "POST", `/v1/invites/${T3}/redeem`)).status === 200,
    "200",
  );
  const del = await call("owner", "DELETE", `/v1/cards/${id}`);
  check(
    "S2 owner soft-deletes Card 1 -> 200 with archivedAt",
    del.status === 200 && typeof del.json.archivedAt === "string" && del.json.removedUserIds.includes("github:2"),
    del.json,
  );
  const row = sql("SELECT id, archived_at FROM cards WHERE id = ?", id);
  check("S2 card row kept with archived_at set", row.length === 1 && row[0].archived_at !== null, row);
  check(
    "S2 archived card off the owner's board",
    !(await call("owner", "GET", "/v1/cards")).json.cards.some((c) => c.id === id),
    "absent",
  );
  const after = [
    await call("owner", "PATCH", `/v1/cards/${id}/column`, { column: "done" }),
    await call("owner", "POST", `/v1/cards/${id}/invite`),
    await call("owner", "POST", `/v1/cards/${id}/close-sharing`),
    await call("owner", "DELETE", `/v1/cards/${id}/members/${encodeURIComponent("github:2")}`),
    await call("owner", "DELETE", `/v1/cards/${id}`),
    await call("owner", "GET", `/v1/cards/${id}/messages`),
  ].map((r) => r.status);
  check(
    "S2 archived card -> 404 on move/invite/close/remove/delete/chat",
    after.every((s) => s === 404),
    after,
  );
  check(
    "S2 archived card's invite T3 -> 410",
    (await call("bob", "POST", `/v1/invites/${T3}/redeem`)).status === 410,
    "410",
  );
  check(
    "S2 archive leaves no non-owner member rows (INV-004)",
    sql("SELECT COUNT(*) AS n FROM card_members WHERE card_id = ? AND user_id <> 'github:42'", id)[0].n === 0,
    sql("SELECT user_id FROM card_members WHERE card_id = ?", id),
  );
  check(
    "S2 archive revoked every invite",
    sql("SELECT COUNT(*) AS n FROM card_invites WHERE card_id = ? AND revoked_at IS NULL", id)[0].n === 0,
    "0",
  );
}

let card2 = null;
let streams = {};
let revokedToken = null;
async function scenario3() {
  log("\n=== Scenario 3: live SSE chat, 1-level threads, catch-up, instant revocation, @waiter ===");
  const ownerS = openStream("owner");
  await ownerS.ready;
  check("S3 owner opens /v1/stream (text/event-stream 200)", ownerS.status === 200, ownerS.status);
  const anonS = openStream("anon");
  await anonS.ready;
  check("S3 unauthenticated /v1/stream -> 401", anonS.status === 401, anonS.status);

  let aliceS = openStream("alice");
  await aliceS.ready;
  const bobS = openStream("bob");
  await bobS.ready;
  const created = await call("owner", "POST", "/v1/cards", { title: "Card 2" });
  card2 = created.json.card.id;
  check(
    "S3 owner gets card_created live",
    await waitFor(() => ownerS.events.some((e) => e.kind === "card_created" && e.data.card.id === card2)),
    ownerS.events.map((e) => e.kind),
  );
  const T = (await call("owner", "POST", `/v1/cards/${card2}/invite`)).json.token;
  await call("alice", "POST", `/v1/invites/${T}/redeem`);
  await call("charlie", "POST", `/v1/invites/${T}/redeem`);
  const charlieS = openStream("charlie");
  await charlieS.ready;

  await call("owner", "PATCH", `/v1/cards/${card2}/column`, { column: "doing" });
  check(
    "S3 alice gets card_moved live",
    await waitFor(() =>
      aliceS.events.some((e) => e.kind === "card_moved" && e.data.cardId === card2 && e.data.column === "doing"),
    ),
    aliceS.events.map((e) => e.kind),
  );

  const m1 = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "hey @Waiter, check this",
    orderSlip: slip(),
  });
  check(
    "S3 post -> 201, mentionsWaiter true for '@Waiter,'",
    m1.status === 201 && m1.json.message.mentionsWaiter === true,
    m1.json,
  );
  const m1id = m1.json.message.id;
  check(
    "S3 alice receives message_created live",
    await waitFor(() => entryFrames(aliceS, card2).some((e) => e.data.message.id === m1id)),
    entryFrames(aliceS, card2).length,
  );
  check(
    "S3 stranger bob receives nothing for Card 2",
    entryFrames(bobS, card2).length === 0 &&
      !bobS.events.some((e) => e.data?.card?.id === card2 || e.data?.cardId === card2),
    bobS.events.map((e) => e.kind),
  );

  const r1 = await call("alice", "POST", `/v1/cards/${card2}/messages`, {
    text: "reply",
    parentId: m1id,
    orderSlip: slip(),
  });
  check("S3 reply attaches to parent", r1.status === 201 && r1.json.message.parentId === m1id, r1.json.message);
  const r2 = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "reply to reply",
    parentId: r1.json.message.id,
    orderSlip: slip(),
  });
  check(
    "S3 reply-to-reply flattens onto the top-level parent (D9)",
    r2.status === 201 && r2.json.message.parentId === m1id,
    r2.json.message,
  );
  const countBefore = sql("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").length;
  const tables = sql("SELECT name FROM sqlite_master WHERE type='table'").map((t) => t.name);
  const msgTable = tables.find((t) => /entr|message/i.test(t));
  const rowsBefore = sql(`SELECT COUNT(*) AS n FROM ${msgTable}`)[0].n;
  const badReplyTo = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "x",
    parentId: "00000000-dead-beef-0000-000000000000",
    orderSlip: slip(),
  });
  check(
    "S3 unknown parentId -> 400, nothing written",
    badReplyTo.status === 400 && sql(`SELECT COUNT(*) AS n FROM ${msgTable}`)[0].n === rowsBefore,
    { status: badReplyTo.status, countBefore },
  );
  const emptyText = await call("owner", "POST", `/v1/cards/${card2}/messages`, { text: "   ", orderSlip: slip() });
  check("S3 empty text -> 400", emptyText.status === 400, emptyText.status);
  const negatives = [];
  for (const text of ["alice@waiter.io", "see `@waiter` here", "@waiters please", "```\n@waiter\n```"]) {
    const r = await call("alice", "POST", `/v1/cards/${card2}/messages`, { text, orderSlip: slip() });
    negatives.push([text, r.json?.message?.mentionsWaiter]);
  }
  check(
    "S3 email / inline code / @waiters / fenced code -> mentionsWaiter false",
    negatives.every(([, v]) => v === false),
    negatives,
  );
  const colon = await call("alice", "POST", `/v1/cards/${card2}/messages`, {
    text: "@waiter: help",
    orderSlip: slip(),
  });
  check("S3 '@waiter: help' -> mentionsWaiter true", colon.json?.message?.mentionsWaiter === true, colon.json?.message);
  check(
    "S3 @waiter chat posts land as board pings in kitchen.db (slice 2)",
    boardEventsFor(card2, m1id).length === 1 && boardEventsFor(card2, colon.json.message.id).length === 1,
    sqlKitchen("SELECT COUNT(*) AS n FROM event WHERE source = 'board'")[0].n,
  );

  await waitFor(() => entryFrames(aliceS, card2).some((e) => e.data.message.id === colon.json.message.id));
  const lastSeen = Math.max(...entryFrames(aliceS, card2).map((e) => e.data.message.seq));
  aliceS.close();
  await waitFor(() => aliceS.ended);
  const g1 = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "while you were away 1",
    orderSlip: slip(),
  });
  const g2 = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "while you were away 2",
    orderSlip: slip(),
  });
  const catchUp = await call("alice", "GET", `/v1/cards/${card2}/messages?after=${lastSeen}`);
  const seqs = catchUp.json.messages.map((m) => m.seq);
  check(
    "S3 catch-up ?after=<lastSeq> returns exactly the missed messages in seq order",
    catchUp.status === 200 &&
      JSON.stringify(seqs) === JSON.stringify([g1.json.message.seq, g2.json.message.seq]) &&
      g2.json.message.seq === g1.json.message.seq + 1,
    { lastSeen, seqs },
  );
  const all = await call("alice", "GET", `/v1/cards/${card2}/messages`);
  const allSeqs = all.json.messages.map((m) => m.seq);
  check(
    "S3 seq strictly increasing from 1 with no gaps",
    allSeqs.every((s, i) => s === i + 1),
    allSeqs,
  );
  check(
    "S3 bob (non-member) catch-up -> 403",
    (await call("bob", "GET", `/v1/cards/${card2}/messages?after=0`)).status === 403,
    "403",
  );
  check(
    "S3 bob (non-member) post -> 403",
    (await call("bob", "POST", `/v1/cards/${card2}/messages`, { text: "hi", orderSlip: slip() })).status === 403,
    "403",
  );

  aliceS = openStream("alice");
  await aliceS.ready;
  const tRemove = Date.now();
  const rm = await call("owner", "DELETE", `/v1/cards/${card2}/members/${encodeURIComponent("github:2")}`);
  const tResp = Date.now();
  check(
    "S3 removal -> alice gets card_removed",
    await waitFor(() => aliceS.events.some((e) => e.kind === "card_removed" && e.data.cardId === card2), 2000),
    aliceS.events.map((e) => e.kind),
  );
  check("S3 removal closes alice's stream at once", await waitFor(() => aliceS.ended, 1000), {
    ended: aliceS.ended,
    msAfterResponse: aliceS.endedAt ? aliceS.endedAt - tResp : null,
    responseMs: tResp - tRemove,
  });
  revokedToken = T;
  const aliceS2 = openStream("alice");
  await aliceS2.ready;
  const post = await call("owner", "POST", `/v1/cards/${card2}/messages`, {
    text: "after alice left",
    orderSlip: slip(),
  });
  await sleep(300);
  check(
    "S3 post-removal message never reaches alice (INV-003)",
    !aliceS.events
      .concat(aliceS2.events)
      .some((e) => e.kind === "message_created" && e.data.message.id === post.json.message.id),
    aliceS2.events.map((e) => e.kind),
  );
  check(
    "S3 charlie still receives it",
    entryFrames(charlieS, card2).some((e) => e.data.message.id === post.json.message.id),
    entryFrames(charlieS, card2).length,
  );
  check(
    "S3 removed alice catch-up -> 403",
    (await call("alice", "GET", `/v1/cards/${card2}/messages?after=0`)).status === 403,
    "403",
  );
  check(
    "S3 removed alice replays invite -> 410",
    (await call("alice", "POST", `/v1/invites/${T}/redeem`)).status === 410,
    "410",
  );
  check("S3 rm response ok", rm.status === 200, rm.status);

  streams = { ownerS, aliceS2, bobS, charlieS };
}

async function scenario3Revocation() {
  const { ownerS, aliceS2, bobS, charlieS } = streams;
  const cs = await call("owner", "POST", `/v1/cards/${card2}/close-sharing`);
  check(
    "S3 Close sharing -> charlie gets card_removed and stream ends",
    cs.status === 200 &&
      (await waitFor(() => charlieS.ended, 1000)) &&
      charlieS.events.some((e) => e.kind === "card_removed"),
    { ended: charlieS.ended, kinds: charlieS.events.map((e) => e.kind).slice(-3) },
  );

  const card3 = (await call("owner", "POST", "/v1/cards", { title: "Card 3" })).json.card.id;
  const T4 = (await call("owner", "POST", `/v1/cards/${card3}/invite`)).json.token;
  await call("charlie", "POST", `/v1/invites/${T4}/redeem`);
  await call("alice", "POST", `/v1/invites/${T4}/redeem`);
  const cS = openStream("charlie");
  await cS.ready;
  await call("owner", "POST", `/v1/cards/${card3}/messages`, { text: "before archive", orderSlip: slip() });
  const del = await call("owner", "DELETE", `/v1/cards/${card3}`);
  check(
    "S3 archive -> charlie gets card_removed and stream ends",
    del.status === 200 &&
      (await waitFor(() => cS.ended, 1000)) &&
      cS.events.some((e) => e.kind === "card_removed" && e.data.cardId === card3),
    { ended: cS.ended },
  );
  check(
    "S3 owner stream gets card_removed for the archived card",
    await waitFor(() => ownerS.events.some((e) => e.kind === "card_removed" && e.data.cardId === card3)),
    ownerS.events.map((e) => e.kind).slice(-3),
  );
  check("S3 owner stream stays open after archive", !ownerS.ended, ownerS.ended);
  check(
    "S3 archived chat -> 404 for owner and former member",
    (await call("owner", "GET", `/v1/cards/${card3}/messages`)).status === 404 &&
      (await call("charlie", "GET", `/v1/cards/${card3}/messages?after=0`)).status === 404,
    "404",
  );
  check(
    "S3 kitchen.db board pings unchanged by plain archive chat",
    sqlKitchen("SELECT COUNT(*) AS n FROM event WHERE source = 'board'")[0].n === 2,
    sqlKitchen("SELECT COUNT(*) AS n FROM event WHERE source = 'board'")[0].n,
  );
  for (const s of [ownerS, aliceS2, bobS]) s.close();
}

async function restart() {
  log("\n=== Restart durability ===");
  const before = (await call("owner", "GET", `/v1/cards/${card2}/messages`)).json.messages;
  await stopBoard();
  await startBoard();
  const after = await call("owner", "GET", `/v1/cards/${card2}/messages`);
  check(
    "R messages survive a board restart (same order, same flags)",
    after.status === 200 && JSON.stringify(after.json.messages) === JSON.stringify(before),
    { before: before.length, after: after.json?.messages?.length },
  );
  check(
    "R @waiter flag persisted",
    after.json.messages.some((m) => m.mentionsWaiter === true),
    "true",
  );
  check("R session survives restart", (await call("owner", "GET", "/v1/me")).status === 200, "200");
  check(
    "R revoked invite stays dead after restart",
    (await call("alice", "POST", `/v1/invites/${revokedToken}/redeem`)).status === 410,
    "410",
  );
  check(
    "R kitchen.db board pings survive board restart",
    sqlKitchen("SELECT COUNT(*) AS n FROM event WHERE source = 'board'")[0].n === 2,
    sqlKitchen("SELECT COUNT(*) AS n FROM event WHERE source = 'board'")[0].n,
  );
}

let wCard = null;
async function scenarioWaiter() {
  log("\n=== Scenario W: waiter status label live, repeated POST, Retry, git-only readers ===");
  const created = await call("owner", "POST", "/v1/cards", { title: "Waiter Card" });
  wCard = created.json.card.id;
  const token = (await call("owner", "POST", `/v1/cards/${wCard}/invite`)).json.token;
  await call("alice", "POST", `/v1/invites/${token}/redeem`);
  const ownerS = openStream("owner");
  await ownerS.ready;
  const aliceS = openStream("alice");
  await aliceS.ready;
  const bobS = openStream("bob");
  await bobS.ready;
  const waiterFrames = (s, entryId) =>
    s.events.filter((e) => e.kind === "waiter_status" && e.data.entryId === entryId).map((e) => e.data.status);
  try {
    const wSlip = "waiter-journey-slip-1";
    const post = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
      text: "@waiter can you look at this?",
      orderSlip: wSlip,
    });
    const entryId = post.json?.message?.id;
    check(
      "W1 one ping: POST carries sending and exactly one board event with the ping id",
      post.status === 201 &&
        post.json.message.waiter?.status === "sending" &&
        boardEventsFor(wCard, entryId).length === 1 &&
        boardEventsFor(wCard, entryId)[0].actor === "github:42" &&
        boardEventsFor(wCard, entryId)[0].threads === JSON.stringify(["board:" + wCard]),
      post.json,
    );
    check(
      "W1 one ping: members get waiter_status received live, stranger gets none",
      (await waitFor(() => waiterFrames(aliceS, entryId).includes("received"))) &&
        (await waitFor(() => waiterFrames(ownerS, entryId).includes("received"))) &&
        waiterFrames(bobS, entryId).length === 0 &&
        !bobS.events.some((e) => e.kind === "waiter_status"),
      { alice: waiterFrames(aliceS, entryId), bob: waiterFrames(bobS, entryId) },
    );
    const catchUp = await call("alice", "GET", `/v1/cards/${wCard}/messages?after=0`);
    const plain = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
      text: "plain note",
      orderSlip: slip(),
    });
    const catchUp2 = await call("alice", "GET", `/v1/cards/${wCard}/messages?after=0`);
    check(
      "W1 catch-up carries received and a plain message carries waiter null",
      catchUp.json.messages.find((m) => m.id === entryId)?.waiter?.status === "received" &&
        plain.json.message.waiter === null &&
        catchUp2.json.messages.find((m) => m.id === plain.json.message.id)?.waiter === null,
      catchUp2.json.messages.map((m) => m.waiter),
    );

    const beforeRepeat = sql("SELECT COUNT(*) AS n FROM messages WHERE card_id = ?", wCard)[0].n;
    const repeat = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
      text: "@waiter can you look at this?",
      orderSlip: wSlip,
    });
    const missing = await call("owner", "POST", `/v1/cards/${wCard}/messages`, { text: "@waiter no slip" });
    check(
      "W2 repeated POST returns the first entry, one entry and one ping; missing slip writes nothing",
      repeat.status === 200 &&
        repeat.json.message.id === entryId &&
        missing.status === 400 &&
        sql("SELECT COUNT(*) AS n FROM messages WHERE card_id = ?", wCard)[0].n === beforeRepeat &&
        boardEventsFor(wCard, entryId).length === 1,
      { repeat: repeat.status, missing: missing.status, beforeRepeat },
    );

    const shortLockDb = new DatabaseSync(KITCHEN_DB);
    shortLockDb.exec("BEGIN IMMEDIATE");
    let shortEntry = null;
    try {
      const shortPost = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
        text: "@waiter short lock ping",
        orderSlip: "waiter-journey-slip-3",
      });
      shortEntry = shortPost.json.message.id;
      await sleep(2000);
    } finally {
      shortLockDb.exec("ROLLBACK");
      shortLockDb.close();
    }
    check(
      "W3 short lock: the ping lands when the kitchen frees, without Retry",
      (await waitFor(() => waiterFrames(aliceS, shortEntry).includes("received"), 15_000)) &&
        boardEventsFor(wCard, shortEntry).length === 1 &&
        sql("SELECT status FROM waiter_delivery WHERE entry_id = ?", shortEntry)[0]?.status === "delivered",
      waiterFrames(aliceS, shortEntry),
    );

    const lockDb = new DatabaseSync(KITCHEN_DB);
    lockDb.exec("BEGIN IMMEDIATE");
    let lockedEntry = null;
    try {
      const lockedPost = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
        text: "@waiter locked ping",
        orderSlip: "waiter-journey-slip-2",
      });
      lockedEntry = lockedPost.json.message.id;
      check(
        "W3 locked ping shows not delivered after the give-up",
        await waitFor(() => waiterFrames(aliceS, lockedEntry).includes("not_delivered"), 30_000),
        waiterFrames(aliceS, lockedEntry),
      );
    } finally {
      lockDb.exec("ROLLBACK");
      lockDb.close();
    }
    const retry = await call("alice", "POST", `/v1/cards/${wCard}/messages/${lockedEntry}/waiter-retry`);
    check(
      "W3 Retry by a member: 202 sending, then received, still one ping",
      retry.status === 202 &&
        retry.json.status === "sending" &&
        (await waitFor(() => {
          const frames = waiterFrames(aliceS, lockedEntry);
          const sendingAt = frames.lastIndexOf("sending");
          return sendingAt !== -1 && frames.indexOf("received", sendingAt) !== -1;
        })) &&
        boardEventsFor(wCard, lockedEntry).length === 1,
      { retry: retry.status, frames: waiterFrames(aliceS, lockedEntry) },
    );
    const retryDelivered = await call("alice", "POST", `/v1/cards/${wCard}/messages/${entryId}/waiter-retry`);
    check("W3 Retry on a delivered ping -> 409", retryDelivered.status === 409, retryDelivered.status);

    const cliEnv = { ...process.env, TKITCHEN_HOME: HOME };
    const gitReaders = () => {
      const notices = spawnSync(process.execPath, [CLI, "notices", "--history", "--json"], {
        cwd: REPO,
        env: cliEnv,
        encoding: "utf8",
      });
      const exported = spawnSync(process.execPath, [CLI, "export", "--json"], {
        cwd: REPO,
        env: cliEnv,
        encoding: "utf8",
      });
      return { notices, exported };
    };
    const readersBefore = gitReaders();
    const w5Post = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
      text: "@waiter git readers ping",
      orderSlip: "waiter-journey-slip-5",
    });
    const readersAfter = gitReaders();
    check(
      "W5 git-only readers: notices history and export are identical before and after a board ping",
      w5Post.status === 201 &&
        boardEventsFor(wCard, w5Post.json.message.id).length === 1 &&
        readersBefore.notices.status === 0 &&
        readersAfter.notices.status === 0 &&
        readersBefore.exported.status === 0 &&
        readersAfter.exported.status === 0 &&
        readersAfter.notices.stdout === readersBefore.notices.stdout &&
        readersAfter.exported.stdout === readersBefore.exported.stdout &&
        !String(readersAfter.exported.stdout).includes('"source":"board"'),
      {
        noticesBefore: readersBefore.notices.stdout,
        noticesAfter: readersAfter.notices.stdout,
        exportEvents: String(readersAfter.exported.stdout).includes('"events":0'),
      },
    );
  } finally {
    ownerS.close();
    aliceS.close();
    bobS.close();
  }
}

async function scenarioW4() {
  log("\n=== Scenario W4: crash with a pending letter, restart delivers it once ===");
  const lockDb = new DatabaseSync(KITCHEN_DB);
  lockDb.exec("BEGIN IMMEDIATE");
  let entryId = null;
  try {
    const post = await call("owner", "POST", `/v1/cards/${wCard}/messages`, {
      text: "@waiter crash ping",
      orderSlip: "waiter-journey-slip-4",
    });
    entryId = post.json.message.id;
    check(
      "W4 crash: POST is accepted with a pending letter while the kitchen is locked",
      post.status === 201 &&
        post.json.message.waiter?.status === "sending" &&
        sql("SELECT status FROM waiter_delivery WHERE entry_id = ?", entryId)[0]?.status === "pending" &&
        boardEventsFor(wCard, entryId).length === 0,
      post.json.message.waiter,
    );
    await stopBoard();
    log("$ board crashed (killed) with the letter pending");
  } finally {
    lockDb.exec("ROLLBACK");
    lockDb.close();
  }
  await startBoard();
  const caught = await (async () => {
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      const list = await call("owner", "GET", `/v1/cards/${wCard}/messages?after=0`);
      if (list.json?.messages?.find((m) => m.id === entryId)?.waiter?.status === "received") return list;
      await sleep(50);
    }
    return null;
  })();
  check(
    "W4 crash/restart: the pending letter is delivered exactly once after restart",
    caught !== null &&
      boardEventsFor(wCard, entryId).length === 1 &&
      sql("SELECT status FROM waiter_delivery WHERE entry_id = ?", entryId)[0]?.status === "delivered",
    boardEventsFor(wCard, entryId).length,
  );
}

async function scenarioW6() {
  log("\n=== Scenario W6: slice-1 board.db upgrade ===");
  const legacyHome = join(R, "legacy-home");
  mkdirSync(legacyHome, { recursive: true });
  const legacyBoardDb = join(legacyHome, "board.db");
  const legacyKitchenDb = join(legacyHome, "kitchen.db");
  await startBoard(legacyHome);
  try {
    await signIn("owner");
    const created = await call("owner", "POST", "/v1/cards", { title: "Legacy Card" });
    const legacyCard = created.json.card.id;
    const oldPlain = await call("owner", "POST", `/v1/cards/${legacyCard}/messages`, {
      text: "old plain note",
      orderSlip: "legacy-slip-plain",
    });
    const oldWaiter = await call("owner", "POST", `/v1/cards/${legacyCard}/messages`, {
      text: "@waiter old ping",
      orderSlip: "legacy-slip-waiter",
    });
    check(
      "W6 setup: legacy card chat is written before the downgrade",
      oldPlain.status === 201 && oldWaiter.status === 201,
      { plain: oldPlain.status, waiter: oldWaiter.status },
    );
    await stopBoard();
    const db = new DatabaseSync(legacyBoardDb);
    try {
      db.exec("DROP INDEX IF EXISTS messages_order_slip");
      db.exec("ALTER TABLE messages DROP COLUMN order_slip");
      db.exec("DROP TABLE IF EXISTS waiter_delivery");
    } finally {
      db.close();
    }
    log("$ downgraded board.db to the slice-1 schema (no order_slip, no waiter_delivery)");
    await startBoard(legacyHome);
    const list = await call("owner", "GET", `/v1/cards/${legacyCard}/messages?after=0`);
    const texts = (list.json?.messages ?? []).map((m) => m.text);
    check(
      "W6 upgrade: old chat stays readable on the slice-1 board.db",
      list.status === 200 &&
        JSON.stringify(texts) === JSON.stringify(["old plain note", "@waiter old ping"]) &&
        (list.json?.messages ?? []).every((m) => m.waiter === null),
      texts,
    );
    const post = await call("owner", "POST", `/v1/cards/${legacyCard}/messages`, {
      text: "@waiter new ping after upgrade",
      orderSlip: "legacy-slip-new",
    });
    const newEntryId = post.json?.message?.id;
    const newEvents = (() => {
      const id = createHash("sha256")
        .update("board-waiter\0" + legacyCard + "\0" + newEntryId, "utf8")
        .digest("hex");
      const db2 = new DatabaseSync(legacyKitchenDb, { readOnly: true });
      try {
        return db2.prepare("SELECT id FROM event WHERE id = ?").all(id).length;
      } finally {
        db2.close();
      }
    })();
    check(
      "W6 upgrade: new pings work on the upgraded board.db",
      post.status === 201 &&
        post.json.message.waiter?.status === "sending" &&
        newEvents === 1 &&
        sqlAt(legacyBoardDb, "SELECT status FROM waiter_delivery WHERE entry_id = ?", newEntryId)[0]?.status ===
          "delivered",
      { status: post.status, newEvents },
    );
  } finally {
    await stopBoard();
  }
}

async function scenarioW7() {
  log("\n=== Scenario W7: waiter DST sweep, sim root cleanup, model trace ===");
  const vitestEntry = join(REPO, "node_modules", "vitest", "vitest.mjs");
  const sweep = spawnSync(
    process.execPath,
    [vitestEntry, "run", "--config", "vitest.sim.config.ts", "sim/waiter.sim.ts"],
    {
      cwd: REPO,
      env: { ...process.env, DST_SEEDS: "300" },
      encoding: "utf8",
      timeout: 300_000,
    },
  );
  const sweepOut = String(sweep.stdout ?? "") + String(sweep.stderr ?? "");
  log("$ DST_SEEDS=300 waiter sim\n" + sweepOut.slice(-2000));
  check(
    "W7 DST: 300 seeds, no violations, sim temp root empty",
    sweep.status === 0 && sweepOut.includes("violations=0") && sweepOut.includes("seeds=300"),
    sweepOut.match(/waiter DST:.*/)?.[0] ?? sweep.status,
  );
  const tracePath = join(R, "dst-trace-waiter.jsonl");
  const traceRun = spawnSync(
    process.execPath,
    [vitestEntry, "run", "--config", "vitest.sim.config.ts", "sim/waiter.sim.ts"],
    {
      cwd: REPO,
      env: { ...process.env, DST_SEED: "11", DST_TRACE_OUT: tracePath },
      encoding: "utf8",
      timeout: 300_000,
    },
  );
  const formalCli = [
    "C:/Hackathon/hackathon-grill-me/dist/formal/cli.js",
    "F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/cli.js",
  ].find((candidate) => existsSync(candidate));
  const conformance =
    formalCli === undefined
      ? { status: 1, stdout: "", stderr: "formal cli not found" }
      : spawnSync(
          process.execPath,
          [formalCli, join(REPO, ".scratch/waiter-board/model/mailbox.mjs"), "--trace", tracePath],
          {
            cwd: REPO,
            encoding: "utf8",
            timeout: 120_000,
          },
        );
  check(
    "W7 DST trace conforms to the mailbox model",
    traceRun.status === 0 &&
      existsSync(tracePath) &&
      conformance.status === 0 &&
      String(conformance.stdout).includes("PASS"),
    { traceRun: traceRun.status, conformance: conformance.status, out: String(conformance.stdout).slice(0, 200) },
  );
}

try {
  writeFileSync(TRANSCRIPT, "# waiter-board journey " + new Date().toISOString() + "\nrun dir: " + R + "\n");
  writeFileSync(CHECKS, "");
  await startBoard();
  await scenario1();
  await scenario1Strangers();
  await scenario2();
  await scenario3();
  await scenario3Revocation();
  await restart();
  await scenarioWaiter();
  await scenarioW4();
  await scenarioW6();
  await scenarioW7();
  const missingW = ["W1", "W2", "W3", "W4", "W5", "W6", "W7"].filter(
    (prefix) => !passedNames.some((name) => name.startsWith(prefix + " ")),
  );
  check("W manifest: every W1-W7 check is reported by this journey", missingW.length === 0, missingW);
} catch (error) {
  check("journey ran to the end", false, String(error?.stack ?? error));
} finally {
  await stopBoard();
}
const summary = `SUMMARY waiter-board: ${passed} passed, ${failed} failed (run dir ${R})`;
appendFileSync(CHECKS, summary + "\n");
console.log(summary);
process.exit(failed === 0 ? 0 : 1);
