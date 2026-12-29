import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dirname, "host-board.ts");

function host(env: Record<string, string>): { status: number | null; stderr: string } {
  const home = mkdtempSync(join(tmpdir(), "host-board-"));
  try {
    const run = spawnSync(process.execPath, [script], {
      env: { PATH: process.env["PATH"] ?? "", HOME: home, USERPROFILE: home, ...env },
      encoding: "utf8",
    });
    return { status: run.status, stderr: run.stderr };
  } finally {
    rmSync(home, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
  }
}

describe("host-board", () => {
  it("refuses without a host name", () => {
    const run = host({});
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("set TKITCHEN_BOARD_HOST_NAME");
  });

  it("refuses a host name that could leave the token folder", () => {
    const run = host({ TKITCHEN_BOARD_HOST_NAME: "../alpha" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("lowercase letters");
  });

  it("refuses when this machine has no token for its host", () => {
    const run = host({ TKITCHEN_BOARD_HOST_NAME: "beta" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("set up tunnel tkitchen-board-beta on this machine first");
  });
});
