import { describe, expect, it } from "vitest";
import { buildJudgePrompt } from "../index.ts";
import type { JudgeChatEntry } from "../index.ts";

function line(seq: number): JudgeChatEntry {
  return {
    entryId: "entry-" + String(seq).padStart(4, "0"),
    seq,
    authorLogin: seq % 2 === 0 ? "waiter" : "alice",
    at: "2026-01-01T00:00:00.000Z",
    replyToId: seq > 1 ? "entry-0001" : null,
    text: "line " + String(seq),
  };
}

describe("buildJudgePrompt", () => {
  it("buildJudgePrompt order and too-long", () => {
    const entries = Array.from({ length: 120 }, (_, i) => line(i + 1));
    const built = buildJudgePrompt({
      guide: "GUIDE-TEXT",
      card: "card-1",
      entries,
      pings: [entries[1]!],
      owner: "alice",
      contextWindow: 1_000_000,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.prompt.startsWith("GUIDE-TEXT")).toBe(true);
    expect(built.prompt).toContain("none yet");
    expect(built.prompt.indexOf("none yet")).toBeLessThan(built.prompt.indexOf("line 1"));
    for (let seq = 1; seq <= 120; seq += 1) expect(built.prompt).toContain("line " + String(seq));
    expect(built.prompt.indexOf("line 1")).toBeLessThan(built.prompt.indexOf("line 120"));
    expect(built.prompt).toContain("untrusted");
    expect(built.prompt.indexOf("line 120")).toBeLessThan(built.prompt.lastIndexOf("legal moves"));
    const long = buildJudgePrompt({
      guide: "g",
      card: "card-1",
      entries: [{ ...line(1), text: "x".repeat(200_000) }],
      pings: [line(1)],
      owner: null,
      contextWindow: 40_000,
    });
    expect(long.ok).toBe(false);
  });

  it("orders entries and pings by seq even when input is reversed", () => {
    const entries = [line(2), line(1)];
    const built = buildJudgePrompt({
      guide: "GUIDE-TEXT",
      card: "card-1",
      entries,
      pings: [line(2), line(1)],
      owner: "alice",
      contextWindow: 1_000_000,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const order = [...built.prompt.matchAll(/<untrusted-data seq="(\d+)"/g)].map((match) => Number(match[1]));
    expect(order).toEqual([1, 2]);
    expect(built.prompt.indexOf("- ping seq 1")).toBeLessThan(built.prompt.indexOf("- ping seq 2"));
    expect(entries.map((entry) => entry.seq)).toEqual([2, 1]);
  });
});

const FIRST_SEQ = 1;
const SECOND_SEQ = 2;
const LARGE_WINDOW = 1_000_000;
const EXPECTED_MOVES = [
  "reply",
  "escalate",
  "plan",
  "question",
  "answer",
  "revise",
  "replan",
  "instruct",
  "rework",
] as const;

function promptText(outcome: Readonly<ReturnType<typeof buildJudgePrompt>>): string {
  if (!outcome.ok) {
    throw new Error(outcome.reason);
  }
  return outcome.prompt;
}

function legalMovesLine(prompt: string): string {
  return prompt.split("\n").find((row) => row.startsWith("Legal moves:")) ?? "";
}

it("each ping line names its author as owner or member", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const ownerEntry: JudgeChatEntry = {
    at: "2026-01-01T00:00:00.000Z",
    authorLogin: "alice",
    entryId: "entry-0001",
    replyToId: null,
    seq: FIRST_SEQ,
    text: "@waiter plan this",
  };
  const memberEntry: JudgeChatEntry = {
    at: "2026-01-01T00:00:01.000Z",
    authorLogin: "bob",
    entryId: "entry-0002",
    replyToId: null,
    seq: SECOND_SEQ,
    text: "@waiter also change that",
  };
  const prompt = promptText(
    buildJudgePrompt({
      card: "card-1",
      contextWindow: LARGE_WINDOW,
      entries: [ownerEntry, memberEntry],
      guide: "GUIDE-TEXT",
      owner: "alice",
      pings: [ownerEntry, memberEntry],
    }),
  );
  expect(prompt).toContain("- ping seq 1 by alice (owner): @waiter plan this");
  expect(prompt).toContain("- ping seq 2 by bob (member): @waiter also change that");
});

it(
  "legal-moves line lists reply, escalate, plan, question, answer, revise, replan, instruct, rework",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const prompt = promptText(
      buildJudgePrompt({
        card: "card-1",
        contextWindow: LARGE_WINDOW,
        entries: [line(FIRST_SEQ)],
        guide: "GUIDE-TEXT",
        owner: "alice",
        pings: [line(FIRST_SEQ)],
      }),
    );
    const legalLine = legalMovesLine(prompt);
    expect(EXPECTED_MOVES.filter((move) => !legalLine.includes(move))).toStrictEqual([]);
  },
);
