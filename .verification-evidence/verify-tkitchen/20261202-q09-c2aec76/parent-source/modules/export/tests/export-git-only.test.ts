import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitchenStore } from "../../triggers/adapters.ts";
import { baseMovedTrigger } from "../../triggers/index.ts";
import type { BoardTrigger } from "../../triggers/index.ts";
import { ReadOnlyExportStore } from "../adapters.ts";
import { exportLines } from "../index.ts";
import type { ExportLine } from "../index.ts";

function endLine(lines: ExportLine[]): Extract<ExportLine, { type: "end" }> {
  const end = lines.find((l) => l.type === "end");
  if (end?.type !== "end") throw new Error("missing end line");
  return end;
}

describe("export with a board Trigger in kitchen.db", () => {
  it("export skips board Triggers and keeps tkitchen.export/1", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tk-export-")), "kitchen.db");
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
    store.close();

    const first = new ReadOnlyExportStore(path);
    const gitOnly = exportLines(first, { machine: "m" });
    first.close();
    expect(gitOnly[0]).toEqual({ type: "header", schema: "tkitchen.export/1", machine: "m", reset: false });
    expect(endLine(gitOnly).events).toBe(1);

    const reopened = new KitchenStore(path);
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
    reopened.insertEvent(board);
    reopened.close();

    const second = new ReadOnlyExportStore(path);
    const withBoard = exportLines(second, { machine: "m" });
    expect(withBoard).toEqual(gitOnly);
    expect(endLine(withBoard).events).toBe(1);
    const again = exportLines(second, { machine: "m", after: endLine(withBoard).cursor });
    expect(again.filter((l) => l.type === "event")).toEqual([]);
    expect(endLine(again).events).toBe(0);
    second.close();
  });
});
