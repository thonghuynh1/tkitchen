import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { closeWorld, makeWorld, postPing } from "../../../../../modules/judge/tests/router-world.ts";

// Separate processes keep the writer and the shutdown observer independent of the board's event loop.
const boardScript = `
  import { runCli } from './modules/cli/adapters.ts';
  import { PiJudgeRunner } from './modules/judge/adapters.ts';
  import { KitchenStore } from './modules/triggers/adapters.ts';
  const ready = Promise.withResolvers();
  process.on('message', (command) => {
    if (command === 'not-ready') ready.resolve();
    // Node on Windows treats kill(SIGTERM) as force-terminate; dispatch the actual board listener via IPC there.
    if (command === 'SIGTERM') process.emit('SIGTERM');
  });
  process.on('SIGTERM', () => process.send({ kind: 'signal-dispatched', at: Date.now() }));
  PiJudgeRunner.prototype.check = async () => {
    process.send({ kind: 'checking' });
    await ready.promise;
    return { ready: false, reason: 'injected NotReady' };
  };
  PiJudgeRunner.prototype.run = async () => { throw new Error('unexpected prompt'); };
  const mark = KitchenStore.prototype.markNotAnswered;
  KitchenStore.prototype.markNotAnswered = function (input) {
    const at = Date.now();
    process.send({ kind: 'mark-enter', at, busyTimeout: this.busyTimeout(), reason: input.reason });
    setTimeout(() => process.send({ kind: 'heartbeat', elapsed: Date.now() - at }), 50);
    try { return mark.call(this, input); }
    finally { process.send({ kind: 'mark-return', elapsed: Date.now() - at }); }
  };
  const code = await runCli(['board', '--host', '127.0.0.1', '--port', '0']);
  process.send({ kind: 'board-return', code, at: Date.now() });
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
  const watchdog = setTimeout(release, 14_000);
  process.on('message', (command) => { if (command === 'release') release(); });
  process.send({ kind: 'held', at: Date.now() });
`;

function launch(script: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env, stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  type Marker = { kind: string; at?: number; code?: number; elapsed?: number; busyTimeout?: number; reason?: string };
  const markers = new Map<string, Marker>();
  let output = "";
  let exit: { code: number | null; signal: string | null; at: number } | undefined;
  child.stdout.on("data", (data) => { output += String(data); });
  child.stderr.on("data", (data) => { output += String(data); });
  child.on("message", (message: Marker) => { markers.set(message.kind, message); });
  const closed = new Promise<void>((resolve) => child.once("close", (code, signal) => {
    exit = { code, signal, at: Date.now() };
    resolve();
  }));
  const marker = (kind: string, timeout = 5_000) => vi.waitFor(() => {
    const seen = markers.get(kind);
    if (!seen) throw new Error(`Missing ${kind}; exit=${JSON.stringify(exit)}; output=${output}`);
    return seen;
  }, { timeout, interval: 10 });
  return { child, marker, markers, closed, get exit() { return exit; } };
}

it("Q4 exits and frees board.lock within 5 s of SIGTERM during startup NotReady write", async () => {
  expect(existsSync(join("dist", "web", "index.html"))).toBe(true);
  const world = makeWorld();
  postPing(world, "@waiter pending before startup");
  const lock = join(world.dir, "board.lock");
  const env = {
    ...process.env, TKITCHEN_HOME: world.dir, TKITCHEN_GITHUB_CLIENT_ID: "fake-client",
    TKITCHEN_GITHUB_CLIENT_SECRET: "fake-secret", TKITCHEN_BOARD_OWNER_GITHUB_ID: "1",
    TKITCHEN_BOARD_PUBLIC_URL: "", TKITCHEN_JUDGE_MODEL: "test/fake",
  };
  const board = launch(boardScript, env);
  let writer: ReturnType<typeof launch> | undefined;
  try {
    await board.marker("checking");
    expect(existsSync(lock)).toBe(true);
    writer = launch(writerScript, env);
    const held = await writer.marker("held");
    board.child.send("not-ready");
    const entered = await board.marker("mark-enter");
    expect(entered.reason).toBe("no waiter on this host");
    const askedAt = Date.now();
    if (process.platform === "win32") board.child.send("SIGTERM");
    else board.child.kill("SIGTERM");
    await delay(5_000);
    const fiveSeconds = {
      elapsed: Date.now() - askedAt,
      exited: board.exit !== undefined,
      lockExists: existsSync(lock),
      writerStillHeld: !writer.markers.has("released"),
      signalDispatched: board.markers.has("signal-dispatched"),
      heartbeatRan: board.markers.has("heartbeat"),
    };
    await delay(1_250);
    writer.child.send("release");
    const release = await writer.marker("released");
    const boardReturn = await board.marker("board-return");
    const markReturn = await board.marker("mark-return");
    const heartbeat = await board.marker("heartbeat");
    await board.closed;
    console.log("Q4", JSON.stringify({ signal: process.platform === "win32" ? "Windows IPC -> process.emit(SIGTERM)" : "OS SIGTERM",
      busyTimeoutMs: entered.busyTimeout, fiveSeconds, heldMs: release.at! - held.at!,
      markBlockedMs: markReturn.elapsed, heartbeatMs: heartbeat.elapsed,
      signalDispatchMs: board.markers.get("signal-dispatched")!.at! - askedAt,
      returnMs: boardReturn.at! - askedAt, exit: board.exit?.code, lockAfterExit: existsSync(lock) }));
    expect(fiveSeconds.writerStillHeld).toBe(true);
    expect(fiveSeconds).toMatchObject({ exited: true, lockExists: false });
  } finally {
    for (const proc of [writer, board]) {
      if (!proc) continue;
      if (!proc.exit) proc.child.kill();
      await proc.closed;
    }
    closeWorld(world);
  }
}, 20_000);
