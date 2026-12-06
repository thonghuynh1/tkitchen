import { describe, it, expect, beforeAll } from "vitest";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "../../testing/adapters.ts";

interface Running {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

function startBoard(home: string): Running {
  const child = spawn(process.execPath, ["modules/cli/lib/adapters/main.ts", "board", "--port", "0"], {
    cwd: process.cwd(),
    env: { ...process.env, TKITCHEN_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (d: Buffer) => {
    out += d.toString();
  });
  child.stderr?.on("data", (d: Buffer) => {
    out += d.toString();
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", (code) => {
      resolve(code);
    });
  });
  return { child, output: () => out, exited };
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 30000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for " + label);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

const run = promisify(execFile);
const WRITER_HOLD_MS = 3000;
const BUILD_TIMEOUT_MS = 120_000;

async function holdBusyV1Kitchen(): Promise<string> {
  const ready = Promise.withResolvers<string>();
  const holder = spawn(process.execPath, ["modules/cli/tests/fixtures/busy-v1-kitchen.mjs", String(WRITER_HOLD_MS)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  holder.stdout.once("data", (chunk: unknown) => {
    ready.resolve(String(chunk).trim());
  });
  return ready.promise;
}

beforeAll(async () => {
  if (!existsSync(join(process.cwd(), "dist", "web", "index.html"))) {
    await run("npm", ["run", "build:web"], { cwd: process.cwd(), shell: true });
  }
}, BUILD_TIMEOUT_MS);

describe("board lock", () => {
  it("second board on one home exits 1", async () => {
    const root = mkdtempSync(join(tmpdir(), "tk-board-lock-"));
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ repos: [], roundMinutes: 60 }));
    const first = startBoard(home);
    try {
      await waitFor(() => existsSync(join(home, "board.lock")), "board.lock");
      await waitFor(() => first.output().includes("board at "), "first board to listen");
      const second = await cli(home, "board", "--port", "0");
      expect(second.code).toBe(1);
      expect(second.stdout + second.stderr).toContain("board already running");
      expect(first.child.exitCode).toBeNull();
      const round = await cli(home, "round");
      expect(round.code).toBe(0);
      expect(existsSync(join(home, "kitchen.lock"))).toBe(false);
      expect(existsSync(join(home, "board.lock"))).toBe(true);
    } finally {
      first.child.kill("SIGTERM");
      await first.exited;
    }
  }, 60000);

  it("waits for a busy kitchen.db upgrade instead of exiting", async () => {
    expect.hasAssertions();
    const board = startBoard(await holdBusyV1Kitchen());
    try {
      await waitFor(() => board.output().includes("board at "), "board to listen after the writer releases");
      expect(board.child.exitCode).toBeNull();
    } finally {
      board.child.kill("SIGTERM");
      await board.exited;
    }
  }, 60_000);
});
