import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";

// The five v1 tables from modules/triggers/tests/judge-upgrade.test.ts; WAL permits readers while the writer holds BEGIN IMMEDIATE.
function makeV1(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL);
      CREATE TABLE disposition (event_id TEXT NOT NULL REFERENCES event(id), thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer));
      CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch));
      CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, behind_by INTEGER, status TEXT NOT NULL CHECK (status IN ('up_to_date','behind','needs_base','ambiguous')), since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch));
      CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT);
      PRAGMA user_version = 1;`);
  } finally { db.close(); }
}

const boardScript = `
  import { runCli } from './modules/cli/adapters.ts';
  import { PiJudgeRunner } from './modules/judge/adapters.ts';
  import { KitchenStore } from './modules/triggers/adapters.ts';
  PiJudgeRunner.prototype.check = async () => ({ ready: false, reason: 'no model in probe' });
  PiJudgeRunner.prototype.run = async () => { throw new Error('unexpected prompt'); };
  const start = Promise.withResolvers();
  process.on('message', (command) => {
    if (command === 'start') start.resolve();
    if (command === 'SIGTERM-cleanup') process.emit('SIGTERM');
    if (command === 'SIGTERM') {
      process.send({ kind: 'signal-dispatched', at: Date.now(), listeners: process.listenerCount('SIGTERM') });
      process.emit('SIGTERM');
    }
  });
  const upgrade = KitchenStore.prototype.upgrade;
  KitchenStore.prototype.upgrade = function () {
    const at = Date.now();
    process.send({ kind: 'upgrade-enter', at, version: this.userVersion(), listeners: process.listenerCount('SIGTERM'), busyTimeoutMs: this.busyTimeout() });
    setTimeout(() => process.send({ kind: 'heartbeat', at: Date.now() }), 50);
    try { return upgrade.call(this); }
    finally { process.send({ kind: 'upgrade-return', at: Date.now(), version: this.userVersion() }); }
  };
  process.send({ kind: 'preloaded', at: Date.now(), listeners: process.listenerCount('SIGTERM') });
  await start.promise;
  process.send({ kind: 'cli-start', at: Date.now() });
  const code = await runCli(['board', '--host', '127.0.0.1', '--port', '0']);
  process.send({ kind: 'board-return', at: Date.now(), code });
  process.exitCode = code;
  process.disconnect();
`;
const writerScript = `
  import { join } from 'node:path';
  import { DatabaseSync } from 'node:sqlite';
  const db = new DatabaseSync(join(process.env.TKITCHEN_HOME, 'kitchen.db'));
  db.exec('BEGIN IMMEDIATE');
  function release() {
    clearTimeout(watchdog);
    db.exec('ROLLBACK');
    db.close();
    process.send({ kind: 'released', at: Date.now() });
    process.disconnect();
  }
  const watchdog = setTimeout(release, 22000);
  process.on('message', (command) => { if (command === 'release') release(); });
  process.send({ kind: 'held', at: Date.now() });
`;

function launch(script: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  type Marker = { kind: string; at: number; code?: number; listeners?: number; version?: number; busyTimeoutMs?: number };
  const markers = new Map<string, Marker>();
  let output = "";
  let exit: { code: number | null; signal: string | null; at: number } | undefined;
  child.stdout.on("data", (chunk) => { output += String(chunk); });
  child.stderr.on("data", (chunk) => { output += String(chunk); });
  child.on("message", (message: Marker) => { markers.set(message.kind, message); });
  const closed = new Promise<void>((resolve) => child.once("close", (code, signal) => {
    exit = { code, signal, at: Date.now() };
    resolve();
  }));
  const marker = (kind: string, timeout = 8_000) => vi.waitFor(() => {
    const seen = markers.get(kind);
    if (!seen) throw new Error(`Missing ${kind}; exit=${JSON.stringify(exit)}; output=${output}`);
    return seen;
  }, { timeout, interval: 10 });
  return { child, marker, markers, closed, get exit() { return exit; } };
}

const modes = process.platform === "win32" ? ["Windows IPC SIGTERM", "Windows OS SIGTERM"] : ["OS SIGTERM"];
it.each(modes)("M1 exits and frees board.lock within 5 s of %s during v1 upgrade", async (mode) => {
  expect(existsSync(join("dist", "web", "index.html"))).toBe(true);
  const home = mkdtempSync(join(tmpdir(), "m1-v1-board-"));
  const lock = join(home, "board.lock");
  const env = { ...process.env, TKITCHEN_HOME: home, TKITCHEN_GITHUB_CLIENT_ID: "", TKITCHEN_GITHUB_CLIENT_SECRET: "",
    TKITCHEN_BOARD_PUBLIC_URL: "", TKITCHEN_JUDGE_MODEL: "" };
  let board: ReturnType<typeof launch> | undefined;
  let writer: ReturnType<typeof launch> | undefined;
  try {
    makeV1(join(home, "kitchen.db"));
    board = launch(boardScript, env);
    const preloaded = await board.marker("preloaded", 25_000);
    writer = launch(writerScript, env);
    await writer.marker("held");
    board.child.send("start");
    const started = await board.marker("cli-start");
    const entered = await board.marker("upgrade-enter");
    expect(entered.version).toBe(1);
    expect(existsSync(lock)).toBe(true);
    await delay(Math.max(0, 1_000 - (Date.now() - entered.at)));
    expect(board.markers.has("upgrade-return")).toBe(false);
    const askedAt = Date.now();
    if (mode.includes("IPC")) board.child.send("SIGTERM");
    else expect(board.child.kill("SIGTERM")).toBe(true);
    let lockGoneAt: number | undefined;
    const watch = setInterval(() => {
      if (lockGoneAt === undefined && !existsSync(lock)) lockGoneAt = Date.now();
    }, 10);
    try {
      await delay(5_000);
      const fiveSeconds = { elapsedMs: Date.now() - askedAt, exited: board.exit !== undefined, lockExists: existsSync(lock),
        writerStillHeld: !writer.markers.has("released"), dispatch: board.markers.has("signal-dispatched"),
        heartbeat: board.markers.has("heartbeat") };
      if (!board.exit) await delay(1_250);
      writer.child.send("release");
      const released = await writer.marker("released");
      if (mode.includes("IPC")) {
        await board.marker("upgrade-return");
        const dispatched = await board.marker("signal-dispatched");
        // Cleanup if the queued signal is delivered before the real board handler is installed.
        if (dispatched.listeners === 0) {
          await delay(250);
          if (!board.exit) board.child.send("SIGTERM-cleanup");
        }
      }
      await Promise.race([board.closed, delay(750)]);
      const sinceSignal = (at?: number) => at === undefined ? null : at - askedAt;
      console.log("M1", JSON.stringify({ mode, signalAfterCliStartMs: askedAt - started.at,
        signalAfterUpgradeEnterMs: askedAt - entered.at, listenersBeforeCli: preloaded.listeners, listenersAtUpgrade: entered.listeners, busyTimeoutMs: entered.busyTimeoutMs,
        fiveSeconds, writerReleaseMs: sinceSignal(released.at), upgradeReturnMs: sinceSignal(board.markers.get("upgrade-return")?.at),
        dispatchMs: sinceSignal(board.markers.get("signal-dispatched")?.at), dispatchListeners: board.markers.get("signal-dispatched")?.listeners,
        exitMs: sinceSignal(board.exit?.at), exitCode: board.exit?.code, exitSignal: board.exit?.signal,
        lockGoneMs: sinceSignal(lockGoneAt), lockExistsNow: existsSync(lock) }));
      expect(fiveSeconds.writerStillHeld).toBe(true);
      expect(fiveSeconds).toMatchObject({ exited: true, lockExists: false });
    } finally { clearInterval(watch); }
  } finally {
    for (const proc of [board, writer]) {
      if (!proc) continue;
      if (!proc.exit) proc.child.kill();
      await proc.closed;
    }
    rmSync(home, { recursive: true, force: true });
  }
}, 48_000);
