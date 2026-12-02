import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SqliteChatStore } from "../../chat/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import type { CardId } from "../../cards/index.ts";
import { SqliteCardStore } from "../../cards/adapters.ts";
import { isChatEntryId } from "../../chat/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { Deliverer, waiterPing, waiterPingId } from "../index.ts";
import type { WaiterLetter } from "../index.ts";

class FixedClock {
  private ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  now(): Date {
    return new Date(this.ms);
  }
  advance(delta: number): void {
    this.ms += delta;
  }
}

class ManualScheduler {
  readonly delays: number[] = [];
  private readonly pending: Array<() => void> = [];
  sleep(ms: number): Promise<void> {
    this.delays.push(ms);
    return new Promise<void>((resolve) => {
      this.pending.push(resolve);
    });
  }
  async pump(): Promise<void> {
    const pending = this.pending.splice(0);
    for (const resolve of pending) resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
}

function requireCardId(raw: string): CardId {
  if (!isCardId(raw)) throw new Error("bad card id");
  return raw;
}
function requireEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) throw new Error("bad entry id");
  return raw;
}

describe("waiter deliverer", () => {
  it("delivers one Waiter ping with the settled fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-"));
    const boardPath = join(dir, "board.db");
    const kitchenPath = join(dir, "kitchen.db");
    const cardStore = new SqliteCardStore(boardPath);
    const chatStore = new SqliteChatStore(boardPath);
    const kitchen = new KitchenStore(kitchenPath);
    try {
      const owner = userIdFromGithub(1);
      const cardId = requireCardId("card-waiter-0001");
      cardStore.createCard({
        id: cardId,
        title: "Card",
        column: "todo",
        ownerId: owner,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      const entry = chatStore.appendEntry({
        orderSlip: "test-slip-1",
        id: requireEntryId("entry-waiter-0001"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(2),
        authorLogin: "alice",
        text: "@waiter can you look at this?",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });

      const clock = new FixedClock(Date.parse("2026-01-01T00:02:00.000Z"));
      const scheduler = new ManualScheduler();
      const deliverer = new Deliverer({
        mailbox: chatStore,
        inbox: {
          insertTrigger: (trigger) => kitchen.insertEvent(trigger),
          hasTrigger: (key) => kitchen.hasEvent(key),
        },
        clock,
        scheduler,
        machine: "test-machine",
      });
      deliverer.wake();

      const boardTriggers = kitchen.listTriggers({ source: "board" });
      expect(boardTriggers).toHaveLength(1);
      const trigger = boardTriggers[0];
      if (trigger === undefined) throw new Error("missing trigger");
      expect(trigger.id).toBe(waiterPingId(cardId, entry.id));
      expect(trigger.source).toBe("board");
      expect(trigger.threads).toEqual(["board:" + cardId]);
      expect(trigger.actor).toBe("github:2");
      expect(trigger.human).toBe(true);
      expect(trigger.addressed).toBe("direct");
      expect(trigger.text).toBe("@waiter can you look at this?");
      expect(trigger.machine).toBe("test-machine");
      expect(trigger.meta).toEqual({ cardId, entryId: entry.id, seq: entry.seq });

      const letters: WaiterLetter[] = chatStore.dueLetters(new Date(Date.parse("2100-01-01T00:00:00.000Z")));
      expect(letters).toHaveLength(0);

      deliverer.wake();
      expect(kitchen.listTriggers({ source: "board" })).toHaveLength(1);

      const ping = waiterPing(
        {
          entryId: entry.id,
          cardId,
          seq: entry.seq,
          authorId: userIdFromGithub(2),
          text: entry.text,
          createdAt: entry.createdAt,
          status: "pending",
          attempts: 0,
          dueAt: entry.createdAt,
        },
        "test-machine",
      );
      expect(ping.id).toBe(trigger.id);
    } finally {
      kitchen.close();
      chatStore.close();
      cardStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("schedules a not-yet-due letter on wake and delivers it when the timer fires", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-future-"));
    const boardPath = join(dir, "board.db");
    const kitchenPath = join(dir, "kitchen.db");
    const cardStore = new SqliteCardStore(boardPath);
    const chatStore = new SqliteChatStore(boardPath);
    const kitchen = new KitchenStore(kitchenPath);
    try {
      const cardId = requireCardId("card-waiter-0003");
      cardStore.createCard({
        id: cardId,
        title: "Card",
        column: "todo",
        ownerId: userIdFromGithub(1),
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      const entry = chatStore.appendEntry({
        orderSlip: "test-slip-2",
        id: requireEntryId("entry-waiter-0003"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(2),
        authorLogin: "alice",
        text: "@waiter later",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      const startMs = Date.parse("2026-01-01T00:02:00.000Z");
      chatStore.recordFailure(entry.id, 1, new Date(startMs + 5000));
      const clock = new FixedClock(startMs);
      const scheduler = new ManualScheduler();
      const deliverer = new Deliverer({
        mailbox: chatStore,
        inbox: {
          insertTrigger: (trigger) => kitchen.insertEvent(trigger),
          hasTrigger: (key) => kitchen.hasEvent(key),
        },
        clock,
        scheduler,
        machine: "m",
      });
      deliverer.wake();
      expect(kitchen.listTriggers({ source: "board" })).toHaveLength(0);
      expect(scheduler.delays).toEqual([5000]);
      clock.advance(5000);
      await scheduler.pump();
      expect(kitchen.listTriggers({ source: "board" })).toHaveLength(1);
      expect(chatStore.dueLetters(new Date(Date.parse("2100-01-01T00:00:00.000Z")))).toHaveLength(0);
    } finally {
      kitchen.close();
      chatStore.close();
      cardStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries after a kitchen failure with backoff and then delivers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tkitchen-waiter-retry-"));
    const boardPath = join(dir, "board.db");
    const kitchenPath = join(dir, "kitchen.db");
    const cardStore = new SqliteCardStore(boardPath);
    const chatStore = new SqliteChatStore(boardPath);
    const kitchen = new KitchenStore(kitchenPath);
    try {
      const cardId = requireCardId("card-waiter-0002");
      cardStore.createCard({
        id: cardId,
        title: "Card",
        column: "todo",
        ownerId: userIdFromGithub(1),
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      });
      chatStore.appendEntry({
        orderSlip: "test-slip-3",
        id: requireEntryId("entry-waiter-0002"),
        cardId,
        replyToId: null,
        authorId: userIdFromGithub(2),
        authorLogin: "alice",
        text: "@waiter retry me",
        mentionsWaiter: true,
        createdAt: "2026-01-01T00:01:00.000Z",
      });
      let failuresLeft = 1;
      const inbox = {
        insertTrigger: (trigger: Parameters<KitchenStore["insertEvent"]>[0]): void => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            throw new Error("SQLITE_BUSY");
          }
          kitchen.insertEvent(trigger);
        },
        hasTrigger: (key: string): boolean => kitchen.hasEvent(key),
      };
      const clock = new FixedClock(Date.parse("2026-01-01T00:02:00.000Z"));
      const scheduler = new ManualScheduler();
      const deliverer = new Deliverer({ mailbox: chatStore, inbox, clock, scheduler, machine: "m" });
      deliverer.wake();
      expect(kitchen.listTriggers({ source: "board" })).toHaveLength(0);
      expect(scheduler.delays).toEqual([1000]);
      clock.advance(1000);
      await scheduler.pump();
      expect(kitchen.listTriggers({ source: "board" })).toHaveLength(1);
      expect(chatStore.dueLetters(new Date(Date.parse("2100-01-01T00:00:00.000Z")))).toHaveLength(0);
    } finally {
      kitchen.close();
      chatStore.close();
      cardStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
