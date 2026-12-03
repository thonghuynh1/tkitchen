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

beforeAll(async () => {
  if (!existsSync(join(process.cwd(), "dist", "web", "index.html"))) {
    await run("npm", ["run", "build:web"], { cwd: process.cwd(), shell: true });
  }
}, 120000);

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
});
