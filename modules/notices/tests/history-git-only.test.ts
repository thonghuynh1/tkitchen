import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitchenStore } from "../../triggers/adapters.ts";
import { baseMovedTrigger } from "../../triggers/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { formatHistory, getHistory } from "../index.ts";

describe("history with a board Trigger in kitchen.db", () => {
  it("history ignores board Triggers", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tk-notices-")), "kitchen.db");
    const store = new KitchenStore(path);
    store.insertEvent(
      baseMovedTrigger({
        repo: "x",
        base: "C",
        oldHead: "0".repeat(40),
        newHead: "a".repeat(40),
        children: ["B"],
        at: "2026-01-01T00:00:00.000Z",
        machine: "m",
      }),
    );
    const before = formatHistory(getHistory(store));
    expect(before).toContain("base=C");
    const board: BoardTrigger = {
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
    store.insertEvent(board);
    expect(formatHistory(getHistory(store))).toBe(before);
    store.close();
  });

  it("judge dispositions do not change history", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tk-notices-")), "kitchen.db");
    const store = new KitchenStore(path);
    const git = baseMovedTrigger({
      repo: "x",
      base: "C",
      oldHead: "0".repeat(40),
      newHead: "a".repeat(40),
      children: ["B"],
      at: "2026-01-01T00:00:00.000Z",
      machine: "m",
    });
    store.insertEvent(git);
    store.insertDisposition({
      eventId: git.id,
      thread: "git:x:B",
      consumer: "notice",
      filtered: false,
      outcome: "behind",
      outcomeEventId: null,
      ruleId: "notice.base-moved",
      policyVersion: 1,
      handbacks: [],
      at: "2026-01-01T00:00:00.000Z",
      meta: { behindBy: 2 },
    });
    const before = formatHistory(getHistory(store));
    const board: BoardTrigger = {
      id: "board-1",
      source: "board",
      threads: ["board:card-1"],
      actor: "github:1",
      human: true,
      addressed: "direct",
      at: "2026-01-01T00:01:00.000Z",
      text: "@waiter please look",
      channel: null,
      url: null,
      machine: "m",
      meta: { cardId: "card-1", entryId: "entry-1", seq: 1 },
    };
    store.insertEvent(board);
    store.insertDisposition({
      eventId: "board-1",
      thread: "board:card-1",
      consumer: "judge",
      filtered: false,
      outcome: "replied",
      outcomeEventId: null,
      ruleId: "judge-v1",
      policyVersion: 1,
      handbacks: [],
      at: "2026-01-01T00:02:00.000Z",
      meta: { judgmentId: "s1", tokens: 3, sessionFile: null },
    });
    expect(formatHistory(getHistory(store))).toBe(before);
    expect(store.listDispositions()).toHaveLength(2);
    expect(store.listDispositions({ consumer: "notice" })).toHaveLength(1);
    expect(store.listDispositions({ consumer: "judge" })).toHaveLength(1);
    store.close();
  });
});
