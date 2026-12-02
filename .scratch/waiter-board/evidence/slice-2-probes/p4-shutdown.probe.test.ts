import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { SqliteIdentityStore } from "../../../../modules/identities/adapters.ts";
import { isSessionId, userIdFromGithub } from "../../../../modules/identities/index.ts";

it("P4 board shuts down cleanly within 2 s with a retry armed", async () => {
  const home = await mkdtemp(join(tmpdir(), "tkitchen-p4-"));
  const boardDb = join(home, "board.db");
  const token = "a".repeat(32);
  const childPath = fileURLToPath(new URL("./p4-board-child.ts", import.meta.url));
  let lock: DatabaseSync | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown[]> | undefined;
  let stdout = "";
  let stderr = "";
  try {
    // Seed a real local session with the store, so CLI need not contact GitHub.
    const identities = new SqliteIdentityStore(boardDb);
    try {
      if (!isSessionId(token)) throw new Error("bad probe token");
      const userId = userIdFromGithub(1);
      const now = Date.now();
      identities.upsertUser({ id: userId, githubId: 1, login: "owner" }, now);
      identities.createSession({ id: token, userId, createdAtMs: now, expiresAtMs: now + 60_000 });
    } finally {
      identities.close();
    }
    child = spawn(process.execPath, ["--experimental-strip-types", "--unhandled-rejections=strict", childPath], {
      env: {
        ...process.env, TKITCHEN_HOME: home, TKITCHEN_GITHUB_CLIENT_ID: "local-probe", NODE_OPTIONS: "",
        TKITCHEN_GITHUB_CLIENT_SECRET: "local-probe", TKITCHEN_BOARD_OWNER_GITHUB_ID: "1", TKITCHEN_BOARD_PUBLIC_URL: "",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    exited = once(child, "close");
    child.stdout?.on("data", (part) => { stdout += String(part); });
    child.stderr?.on("data", (part) => { stderr += String(part); });
    const deadline = Date.now() + 4000;
    let url: string | undefined;
    while (Date.now() < deadline && child.exitCode === null) {
      url = /board at (http:\/\/[^\s]+)/.exec(stdout)?.[1];
      if (url !== undefined) break;
      await sleep(15);
    }
    if (url === undefined) throw new Error("board startup failed: " + stderr);
    lock = new DatabaseSync(join(home, "kitchen.db"));
    lock.exec("BEGIN IMMEDIATE");
    const headers = { cookie: `tkitchen_session=${token}`, "content-type": "application/json" };
    const post = (path: string, body: unknown) => fetch(url + path, {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(2000),
    });
    const card = await post("/v1/cards", { title: "Shutdown probe" });
    expect(card.status).toBe(201);
    const { card: { id } } = await card.json();
    const message = await post(`/v1/cards/${id}/messages`, { text: "@waiter hi", orderSlip: "p4-shutdown-slip" });
    expect(message.status).toBe(201);
    await message.text();
    const db = new DatabaseSync(boardDb, { readOnly: true });
    try {
      const pending = db.prepare("SELECT status, attempts, due_at FROM waiter_delivery").get();
      console.log({ pending });
      expect(pending).toMatchObject({ status: "pending", attempts: 1 });
      expect(Date.parse(String(pending?.due_at))).toBeGreaterThan(Date.now());
    } finally {
      db.close();
    }
    const start = performance.now();
    if (process.platform === "win32") child.send("shutdown");
    else child.kill("SIGINT");
    const timeout = new AbortController();
    const outcome = await Promise.race([exited, sleep(2000, "timeout", { signal: timeout.signal })]);
    timeout.abort();
    console.log({ outcome, elapsedMs: Math.round(performance.now() - start) });
    expect(outcome).not.toBe("timeout");
    expect(stdout).toContain("runCli shutdown complete");
    expect(stderr).not.toMatch(/unhandled.?rejection|database is not open/i);
    expect(outcome).toEqual([0, null]);
  } finally {
    lock?.close();
    if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    console.log({ stdout, stderr });
    await rm(home, { recursive: true, force: true });
  }
}, 10_000);
