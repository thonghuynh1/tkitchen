import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const scripts = join(repo, ".verification-skills/verify-tkitchen/scripts");
const run = resolve(process.argv[2] ?? join(repo, ".verification-evidence/verify-tkitchen/20261202-indicate-slice-2/p7"));
const publicUrl = "https://board.example.test";
const transcript = join(run, "transcript.log");
const log = (line) => appendFileSync(transcript, line + "\n");
let failures = 0;
function check(label, ok, detail = "") {
  const line = `${ok ? "PASS" : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`;
  appendFileSync(join(run, "checks.log"), line + "\n");
  console.log(line);
  if (!ok) failures++;
}
function vt(verb, args = [], env = process.env) {
  const result = spawnSync(process.execPath, [join(scripts, "vt.mjs"), verb, run, ...args], {
    cwd: repo, env, timeout: 120_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`vt ${verb}: ${result.error ?? result.status}\n${result.stderr}\n${result.stdout}`);
  }
  return result.stdout;
}
const save = (name, bytes) => writeFileSync(join(run, name), bytes);
const snapshot = (when) => {
  const bytes = vt("sql", ["SELECT rowid, * FROM event ORDER BY rowid"]);
  save(`events-${when}.json`, bytes);
  return JSON.parse(bytes);
};
function readers(when) {
  const notices = vt("kt", ["--", "notices", "--history", "--json"]);
  // Export is read-only. Without --after, both calls export from the beginning.
  const exported = vt("kt", ["--", "export", "--json"]);
  save(`notices-${when}.json`, notices);
  save(`export-${when}.ndjson`, exported);
  return { notices, exported };
}
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function compare(label, before, after) {
  check(`${label} byte equality`, before.equals(after),
    `before ${before.length} B sha256=${sha(before)}; after ${after.length} B sha256=${sha(after)}`);
}

// Adapt the waiter's journey board start, cookie jar, fake GitHub sign-in and Order slip.
async function postWaiter() {
  const fake = pathToFileURL(join(scripts, "fake-github-fetch.mjs")).href;
  vt("board-start", [], {
    ...process.env,
    NODE_OPTIONS: `--import ${fake}`,
    TKITCHEN_BOARD_PUBLIC_URL: publicUrl + "/",
    TKITCHEN_GITHUB_CLIENT_ID: "verify-client",
    TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret",
    TKITCHEN_BOARD_OWNER_GITHUB_ID: "42",
    FAKE_GITHUB_USERS: JSON.stringify({ owner: [42, "owner"] }),
    FAKE_GITHUB_LOG: join(run, "fake-github.log"),
  });
  const until = Date.now() + 20_000;
  const boardLog = join(run, "board.log");
  let base;
  while (Date.now() < until) {
    base = /board at (http:\/\/\S+)/.exec(readFileSync(boardLog, "utf8"))?.[1]?.replace(/\/$/, "");
    if (base) break;
    await sleep(50);
  }
  if (!base) throw new Error(`board failed to start: ${readFileSync(boardLog, "utf8")}`);
  const cookies = new Map();
  async function call(method, path, status, body) {
    const headers = { cookie: [...cookies.values()].join("; ") };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(base + path, {
      method, headers, body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(10_000),
    });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";")[0];
      const key = pair.slice(0, pair.indexOf("="));
      if (pair.endsWith("=") || /max-age=0/i.test(header)) cookies.delete(key);
      else cookies.set(key, pair);
    }
    const text = await response.text();
    log(`> ${method} ${path}${body ? " " + JSON.stringify(body) : ""}\n< ${response.status} ${text}`);
    if (response.status !== status) throw new Error(`${method} ${path}: expected ${status}, got ${response.status}`);
    return { location: response.headers.get("location"), json: text ? JSON.parse(text) : null };
  }
  const start = await call("GET", "/v1/auth/github?returnTo=%2F", 302);
  const authorize = new URL(start.location);
  if (authorize.origin !== "https://github.com") throw new Error("unexpected OAuth redirect");
  await call("GET", "/v1/auth/github/callback?code=owner&state=" + encodeURIComponent(authorize.searchParams.get("state")), 302);
  const { json: { card } } = await call("POST", "/v1/cards", 201, { title: "P7 git readers" });
  const { json: { message } } = await call("POST", `/v1/cards/${card.id}/messages`, 201, {
    text: "@waiter can you look at this?", orderSlip: "p7-git-only-cli-slip",
  });
  return createHash("sha256").update(`board-waiter\0${card.id}\0${message.id}`).digest("hex");
}

let ownsRun = false;
try {
  vt("new");
  ownsRun = true;
  vt("doctor");
  vt("branch", ["dev", "C", "main"]);
  vt("branch", ["dev", "B", "C"]);
  vt("bases", ['{"C":"main","B":"C"}']);
  vt("kt", ["--", "round"]);
  vt("commit", ["mate", "C", "1"]);
  vt("kt", ["--", "round"]);
  const before = readers("before");
  const beforeRows = snapshot("before");
  const ids = new Set(beforeRows.filter((e) => e.source === "git").map((e) => e.id));
  const history = JSON.parse(before.notices).history;
  const events = before.exported.toString().trim().split(/\r?\n/).map(JSON.parse).filter((line) => line.type === "event");
  const isGit = (e) => e.source === "git" && ids.has(e.id);
  check("before notices has git Triggers", history.length > 0 && history.every(({ event }) => isGit(event)), String(history.length));
  check("before export has git Triggers", events.length > 0 && events.every(isGit), String(events.length));
  const boardId = await postWaiter();
  const until = Date.now() + 10_000;
  let count;
  do {
    count = JSON.parse(vt("sql", ["SELECT COUNT(*) AS n FROM event WHERE source='board'"]))[0].n;
    if (count === 1) break;
    await sleep(50);
  } while (Date.now() < until);
  const after = readers("after");
  const afterRows = snapshot("after");
  check("exactly one board row for the post", count === 1 && afterRows.some((e) => e.id === boardId && e.source === "board"), String(count));
  check("SQL event snapshot differs only by the board row", JSON.stringify(afterRows.filter((e) => e.id !== boardId)) === JSON.stringify(beforeRows));
  compare("notices stdout", before.notices, after.notices);
  compare("export stdout", before.exported, after.exported);
} catch (error) {
  if (ownsRun) check("probe completed", false, error.stack);
  else { failures++; console.error(error.stack); }
} finally {
  if (ownsRun && existsSync(join(run, "state.json"))) {
    try { vt("cleanup"); }
    catch (error) { check("vt cleanup", false, error.stack); }
  }
}
process.exitCode = failures ? 1 : 0;
