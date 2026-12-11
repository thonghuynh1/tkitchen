import type { JudgeChatEntry, JudgePrompt } from "../index.ts";
import { closeWorld, makeWorld, postPing } from "./router-world.ts";
import { expect, it } from "vitest";
import { PLAN_LOOP } from "../../plans/index.ts";
import { buildJudgePrompt } from "../index.ts";
import { chatPoster } from "./chat-entries.ts";
import { realChatPort } from "./real-chat-port.ts";

const CHARS_PER_TOKEN = 4;
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FIVE = 5;
const TEN = 10;
const TWENTY = 20;
const SIX_K_TOKENS = 6000;
const TWELVE_K_TOKENS = 12_000;
const THIRTY_K_TOKENS = 30_000;
const SIX_K_CHARS = SIX_K_TOKENS * CHARS_PER_TOKEN;
const TWELVE_K_CHARS = TWELVE_K_TOKENS * CHARS_PER_TOKEN;
const THIRTY_K_CHARS = THIRTY_K_TOKENS * CHARS_PER_TOKEN;
const SUMMARY_CUT_TOKENS = 8000;
const ENTRY_COUNT = 300;
const ENTRY_BODY_CHARS = 1180;
const READS_LEFT_40K = 40_000;
const SHORT_COUNT = 5;
const FOUR = 4;
const SUMMARY_RE = /<untrusted-data summary-upto-seq="0">(?<body>[^<]+)<\/untrusted-data>/u;
const EXPECTED_SKIPPED_300 = "messages 1–240 not shown; use chat_search";

function seedEntries(post: (text: string) => number, count: number, bodyChars: number): void {
  for (let index = ONE; index <= count; index += ONE) {
    post(`msg-${String(index)} ${"a".repeat(bodyChars)}`);
  }
}

function lastEntry(entries: readonly Readonly<JudgeChatEntry>[]): Readonly<JudgeChatEntry> {
  const found = entries.at(-ONE) ?? null;
  if (found === null) {
    throw new TypeError("missing last entry");
  }
  return found;
}

function firstEntry(entries: readonly Readonly<JudgeChatEntry>[]): Readonly<JudgeChatEntry> {
  const found = entries.at(ZERO) ?? null;
  if (found === null) {
    throw new TypeError("missing first entry");
  }
  return found;
}

function run300Entries(): JudgePrompt {
  const world = makeWorld();
  try {
    const post = chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore });
    seedEntries(post, ENTRY_COUNT, ENTRY_BODY_CHARS);
    const entries = realChatPort(world.chatStore).lines(world.cardId);
    return buildJudgePrompt({
      card: world.cardId,
      entries,
      guide: "GUIDE",
      owner: "alice",
      pings: [lastEntry(entries)],
      summary: { text: "earlier summary", uptoSeq: TEN },
    });
  } finally {
    closeWorld(world);
  }
}

function runSingle30kEntry(): JudgePrompt {
  const world = makeWorld();
  try {
    const post = chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore });
    post("z".repeat(THIRTY_K_CHARS));
    const entries = realChatPort(world.chatStore).lines(world.cardId);
    return buildJudgePrompt({
      card: world.cardId,
      entries,
      guide: "GUIDE",
      owner: "alice",
      pings: [firstEntry(entries)],
    });
  } finally {
    closeWorld(world);
  }
}

interface ShortChatSnapshot {
  readonly allPresent: boolean;
  readonly hasNotShown: boolean;
  readonly mustSummarize: boolean;
}

function runShortChat(): ShortChatSnapshot {
  const world = makeWorld();
  try {
    const post = chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore });
    seedEntries(post, SHORT_COUNT, TWENTY);
    const entries = realChatPort(world.chatStore).lines(world.cardId);
    const built = buildJudgePrompt({
      card: world.cardId,
      entries,
      guide: "GUIDE",
      owner: "alice",
      pings: [lastEntry(entries)],
    });
    const allPresent = Array.from({ length: SHORT_COUNT }, (_unused, idx) =>
      built.prompt.includes(`msg-${String(idx + ONE)}`),
    ).every(Boolean);
    return { allPresent, hasNotShown: built.prompt.includes("not shown"), mustSummarize: built.mustSummarize };
  } finally {
    closeWorld(world);
  }
}

function summaryTokensIn(prompt: string): number {
  const match = SUMMARY_RE.exec(prompt);
  if (match === null) {
    return ZERO;
  }
  return Math.ceil(match[ZERO].length / CHARS_PER_TOKEN);
}

interface HeavySnapshot {
  readonly calls: readonly number[];
  readonly entryPushTag: string;
  readonly hasTruncated: boolean;
  readonly pingsIncluded: number;
  readonly readsLeft: number;
  readonly summaryCut: boolean;
  readonly usedTokens: number;
}

function entryPushState(prompt: string): "present" | "absent" {
  if (prompt.includes('<untrusted-data seq="')) {
    return "present";
  }
  return "absent";
}

function buildHeavyPrompt(
  cardKey: string,
  entries: readonly Readonly<JudgeChatEntry>[],
  summary: Readonly<{ readonly text: string; readonly uptoSeq: number }> | null,
): JudgePrompt {
  return buildJudgePrompt({
    card: cardKey,
    entries,
    guide: "GUIDE",
    owner: "alice",
    pings: entries,
    summary,
  });
}

function seedFiveHeavyPings(postOne: (text: string) => void): void {
  for (let index = ONE; index <= FIVE; index += ONE) {
    postOne(`@waiter ping-${String(index)} ${"p".repeat(SIX_K_CHARS)}`);
  }
}

async function drainWorld(start: () => Promise<void>, notify: () => void, idle: () => Promise<void>): Promise<void> {
  await start();
  notify();
  await idle();
}

async function runHeavySummaryAndPings(): Promise<HeavySnapshot> {
  const world = makeWorld();
  try {
    world.kitchen.saveSummary({
      at: world.clock.now().toISOString(),
      cardKey: world.cardId,
      sessionKey: "prior-session",
      summary: { text: "s".repeat(TWELVE_K_CHARS), uptoSeq: ZERO },
    });
    seedFiveHeavyPings((text: string): void => {
      postPing(world, text);
    });
    const built = buildHeavyPrompt(
      world.cardId,
      realChatPort(world.chatStore).lines(world.cardId),
      world.kitchen.lastSummary(world.cardId),
    );
    world.runner.summaryFor = (): string => "summary of pings";
    await drainWorld(
      async () => world.router.start(),
      () => {
        world.router.notify();
      },
      async () => world.router.idle(),
    );
    return {
      calls: world.runner.calls,
      entryPushTag: entryPushState(built.prompt),
      hasTruncated: built.prompt.includes("[truncated, use chat_search]"),
      pingsIncluded: built.pings.length,
      readsLeft: PLAN_LOOP.chatBudgetTokens - built.usedTokens,
      summaryCut: summaryTokensIn(built.prompt) > ZERO && summaryTokensIn(built.prompt) <= SUMMARY_CUT_TOKENS,
      usedTokens: built.usedTokens,
    };
  } finally {
    closeWorld(world);
  }
}

it("300 entries → summary + newest ≤ 20k + 'messages 1–240 not shown'", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const built = run300Entries();
  expect([
    built.usedTokens <= PLAN_LOOP.chatPushTokens,
    built.prompt.includes("earlier summary"),
    built.prompt.includes(EXPECTED_SKIPPED_300),
    built.mustSummarize,
    built.uptoSeq,
  ]).toStrictEqual([true, true, true, true, ENTRY_COUNT]);
});

function runOmittedNewestEntry(): {
  readonly hasSkippedLine: boolean;
  readonly mustSummarize: boolean;
  readonly uptoSeq: number;
} {
  const world = makeWorld();
  try {
    const post = chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore });
    for (let index = ONE; index <= FOUR; index += ONE) {
      post(`@waiter ping-${String(index)} ${"p".repeat(SIX_K_CHARS)}`);
    }
    post(`LATEST_DECISION ${"z".repeat(THIRTY_K_CHARS)}`);
    const entries = realChatPort(world.chatStore).lines(world.cardId);
    const built = buildJudgePrompt({
      card: world.cardId,
      entries,
      guide: "GUIDE",
      owner: "alice",
      pings: entries.slice(ZERO, FOUR),
    });
    return {
      hasSkippedLine: built.prompt.includes("messages 5–5 not shown; use chat_search"),
      mustSummarize: built.mustSummarize,
      uptoSeq: built.uptoSeq,
    };
  } finally {
    closeWorld(world);
  }
}

it(
  "newest entry that does not fit after pings emits a skipped-range line and requires a summary",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    expect(runOmittedNewestEntry()).toStrictEqual({
      hasSkippedLine: true,
      mustSummarize: true,
      uptoSeq: FOUR,
    });
  },
);

it("one 30k entry → truncated marker", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const built = runSingle30kEntry();
  expect([
    built.prompt.includes("[truncated, use chat_search]"),
    built.usedTokens <= PLAN_LOOP.chatPushTokens,
  ]).toStrictEqual([true, true]);
});

it("short chat → everything, no skipped line", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(runShortChat()).toStrictEqual({ allPresent: true, hasNotShown: false, mustSummarize: false });
});

it(
  "a 12k summary and five 6k pings → summary cut to 8k, three pings cut to 4k fit, two stay pending for the next session, push 0, reads left 40k",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    const snapshot = await runHeavySummaryAndPings();
    expect(snapshot).toStrictEqual({
      calls: [THREE, TWO],
      entryPushTag: "absent",
      hasTruncated: true,
      pingsIncluded: THREE,
      readsLeft: READS_LEFT_40K,
      summaryCut: true,
      usedTokens: PLAN_LOOP.chatPushTokens,
    });
  },
);
