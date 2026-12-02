import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";
import { KitchenStore } from "../adapters.ts";
import { baseMovedTrigger } from "../index.ts";
import type { BoardTrigger } from "../index.ts";

function gitTrigger() {
  return baseMovedTrigger({
    repo: "x",
    base: "C",
    oldHead: "0".repeat(40),
    newHead: "a".repeat(40),
    children: ["B"],
    at: "2026-01-01T00:00:00.000Z",
    machine: "m",
  });
}

function boardTrigger(): BoardTrigger {
  return {
    id: "board-1",
    source: "board",
    threads: ["card:card-1"],
    actor: "alice",
    human: true,
    addressed: null,
    at: "2026-01-01T00:01:00.000Z",
    text: "@waiter please look",
    channel: null,
    url: null,
    machine: "m",
    meta: { cardId: "card-1", entryId: "entry-1", seq: 1 },
  };
}

function tempStore(): { path: string; store: KitchenStore } {
  const path = join(mkdtempSync(join(tmpdir(), "tk-board-")), "kitchen.db");
  return { path, store: new KitchenStore(path) };
}

function insertRaw(path: string, key: string, source: string, seq: number, meta: string): void {
  const db = new DatabaseSync(path);
  db.prepare(
    "INSERT INTO event (id, seq, source, threads, actor, human, addressed, at, text, channel, url, machine, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(key, seq, source, "[]", "alice", 1, null, "2026-01-01T00:02:00.000Z", null, null, null, "m", meta);
  db.close();
}

describe("board triggers in kitchen.db", () => {
  it("lists git and board Triggers with meta per source", () => {
    const { path, store } = tempStore();
    store.insertEvent(gitTrigger());
    store.insertEvent(boardTrigger());
    const all = store.listTriggers();
    expect(all).toHaveLength(2);
    const git = all.find((t) => t.source === "git");
    const board = all.find((t) => t.source === "board");
    if (git?.source !== "git" || board?.source !== "board") throw new Error("missing a trigger source");
    expect(git.meta.base).toBe("C");
    expect(board.meta).toEqual({ cardId: "card-1", entryId: "entry-1", seq: 1 });
    const gitOnly = store.listTriggers({ source: "git" });
    expect(gitOnly).toHaveLength(1);
    expect(gitOnly[0]?.source).toBe("git");
    expect(store.listTriggers({ source: "board" })).toHaveLength(1);
    store.close();

    const forge = tempStore();
    forge.store.insertEvent(gitTrigger());
    insertRaw(forge.path, "forge-1", "forge", 2, "{}");
    expect(() => forge.store.listTriggers()).toThrow("bad event source");
    forge.store.close();

    const badBoard = tempStore();
    insertRaw(
      badBoard.path,
      "board-bad",
      "board",
      1,
      JSON.stringify({ cardId: "card-1", entryId: "entry-1", seq: "1" }),
    );
    expect(() => badBoard.store.listTriggers()).toThrow("bad event meta");
    badBoard.store.close();
    expect(path).toContain("kitchen.db");
  });

  it("two writer processes keep every distinct Trigger with its own seq", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tk-cold-"));
    const path = join(dir, "kitchen.db");
    const script = pathJoin(dirname(fileURLToPath(import.meta.url)), "fixtures", "concurrent-writer.mjs");
    const perWriter = 40;
    const runWriter = (prefix: string): Promise<void> =>
      new Promise((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [script, path, prefix, String(perWriter), dir], {
          stdio: ["ignore", "ignore", "pipe"],
        });
        let stderr = "";
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.once("error", rejectRun);
        child.once("exit", (code) => {
          if (code === 0) resolveRun();
          else rejectRun(new Error("writer " + prefix + " exited " + String(code) + ": " + stderr));
        });
      });
    const writers = Promise.all([runWriter("board-a-"), runWriter("board-b-")]);
    const ready = (prefix: string): boolean => existsSync(join(dir, "ready-" + prefix));
    const deadline = Date.now() + 15000;
    while (!ready("board-a-") || !ready("board-b-")) {
      if (Date.now() > deadline) throw new Error("writers did not reach the start barrier");
      await new Promise<void>((resolveWait) => {
        setTimeout(resolveWait, 5);
      });
    }
    writeFileSync(join(dir, "go"), "1");
    await writers;
    const reopened = new KitchenStore(path);
    const all = reopened.listTriggers();
    expect(reopened.userVersion()).toBe(1);
    expect(all).toHaveLength(perWriter * 2);
    expect(reopened.hasEvent("board-a-0")).toBe(true);
    expect(reopened.hasEvent("board-b-0")).toBe(true);
    const seqs = reopened.listEvents().map((r) => r["seq"]);
    expect([...seqs].sort((a, b) => Number(a) - Number(b))).toEqual(
      Array.from({ length: perWriter * 2 }, (_, i) => i + 1),
    );
    reopened.close();
  }, 30000);

  it("a prompt kitchen store fails a locked write at once while the default waits", () => {
    const { path, store } = tempStore();
    const prompt = new KitchenStore(path, { busyTimeoutMs: 0 });
    expect(prompt.busyTimeout()).toBe(0);
    const locker = new DatabaseSync(path);
    locker.exec("BEGIN IMMEDIATE");
    try {
      const started = Date.now();
      expect(() => prompt.insertEvent(boardTrigger())).toThrow();
      expect(Date.now() - started).toBeLessThan(4000);
      expect(prompt.hasEvent(boardTrigger().id)).toBe(false);
    } finally {
      locker.exec("ROLLBACK");
      locker.close();
      prompt.close();
      store.close();
    }
  });

  it("kitchen store is WAL with busy timeout and hasEvent", () => {
    const { store } = tempStore();
    expect(store.journalMode()).toBe("wal");
    expect(store.busyTimeout()).toBe(5000);
    const trigger = gitTrigger();
    expect(store.hasEvent(trigger.id)).toBe(false);
    store.insertEvent(trigger);
    expect(store.hasEvent(trigger.id)).toBe(true);
    store.insertEvent(trigger);
    expect(store.countRows("event")).toBe(1);
    store.close();
  });
});
