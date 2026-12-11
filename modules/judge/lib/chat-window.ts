import type { JudgeChatEntry, JudgeSummary } from "./contract.ts";
import { PLAN_LOOP } from "../../plans/index.ts";

const CHARS_PER_TOKEN = 4;
const NONE = 0;
const SEPARATOR_CHARS = 1;
const TRUNCATED_MARKER = " [truncated, use chat_search]";

type EntryView = Readonly<JudgeChatEntry>;

function tokensForChars(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function tokensOf(text: string): number {
  return tokensForChars(text.length);
}

function renderEntry(entry: EntryView, replyTo: string, text: string): string {
  return `<untrusted-data seq="${String(entry.seq)}" author="${entry.authorLogin}" at="${entry.at}" reply-to="${replyTo}">${text}</untrusted-data>`;
}

function renderEntries(entries: readonly EntryView[]): string {
  return entries.map((entry) => renderEntry(entry, entry.replyToId ?? "none", entry.text)).join("\n");
}

function fitText(render: (text: string) => string, text: string, capTokens: number): string {
  if (tokensOf(render(text)) <= capTokens) {
    return text;
  }
  const overhead = render("").length + TRUNCATED_MARKER.length;
  const room = Math.max(NONE, capTokens * CHARS_PER_TOKEN - overhead);
  return text.slice(NONE, room) + TRUNCATED_MARKER;
}

function fitLine(render: (text: string) => string, text: string, capTokens: number): string {
  return render(fitText(render, text, capTokens));
}

function bySeq(entries: readonly EntryView[]): EntryView[] {
  return entries.toSorted((left, right) => left.seq - right.seq);
}

interface ChatWindowInput {
  readonly entries: readonly EntryView[];
  readonly entryLine: (entry: EntryView, text: string) => string;
  readonly pingLine: (entry: EntryView, text: string) => string;
  readonly pings: readonly EntryView[];
  readonly summary: Readonly<JudgeSummary> | null;
  readonly summaryLine: (summary: Readonly<JudgeSummary>, text: string) => string;
}

interface SkippedRange {
  readonly from: number;
  readonly to: number;
}

interface ChatWindow {
  readonly entryLines: readonly string[];
  readonly mustSummarize: boolean;
  readonly pingLines: readonly string[];
  readonly pingsIncluded: readonly EntryView[];
  readonly skipped: SkippedRange | null;
  readonly summaryLine: string | null;
  readonly uptoSeq: number;
  readonly usedTokens: number;
}

class LinePacker {
  private readonly lines: string[] = [];
  private readonly shown: EntryView[] = [];
  private used: number;

  public constructor(used: number) {
    this.used = used;
  }

  public tryAdd(entry: EntryView, line: string): boolean {
    const cost = tokensOf(line);
    if (this.used + cost > PLAN_LOOP.chatPushTokens) {
      return false;
    }
    this.used += cost;
    this.lines.push(line);
    this.shown.push(entry);
    return true;
  }

  public lineList(): string[] {
    return this.lines;
  }

  public shownList(): EntryView[] {
    return this.shown;
  }

  public usedTokens(): number {
    return this.used;
  }
}

function packPings(input: Readonly<ChatWindowInput>, used: number): LinePacker {
  const packer = new LinePacker(used);
  for (const ping of bySeq(input.pings)) {
    const line = fitLine((text) => input.pingLine(ping, text), ping.text, PLAN_LOOP.chatPingLineTokens);
    if (!packer.tryAdd(ping, line)) {
      break;
    }
  }
  return packer;
}

function packNewest(input: Readonly<ChatWindowInput>, afterSeq: number, used: number): LinePacker {
  const packer = new LinePacker(used);
  for (const entry of bySeq(input.entries).toReversed()) {
    if (entry.seq <= afterSeq) {
      break;
    }
    const line = fitLine((text) => input.entryLine(entry, text), entry.text, PLAN_LOOP.chatEntryTokens);
    if (!packer.tryAdd(entry, line)) {
      break;
    }
  }
  return packer;
}

function isHidden(entry: EntryView, shown: ReadonlySet<number>, uptoSeq: number): boolean {
  return entry.seq <= uptoSeq && !shown.has(entry.seq);
}

function skippedRange(entries: readonly EntryView[], shown: ReadonlySet<number>, uptoSeq: number): SkippedRange | null {
  let from = NONE;
  let to = NONE;
  for (const entry of bySeq(entries)) {
    if (isHidden(entry, shown, uptoSeq)) {
      if (from === NONE) {
        from = entry.seq;
      }
      to = entry.seq;
    }
  }
  if (from === NONE) {
    return null;
  }
  return { from, to };
}

function summaryLineOf(input: Readonly<ChatWindowInput>): string | null {
  const { summary } = input;
  if (summary === null) {
    return null;
  }
  return fitLine((text) => input.summaryLine(summary, text), summary.text, PLAN_LOOP.chatSummaryTokens);
}

function summaryUptoOf(summary: Readonly<JudgeSummary> | null): number {
  if (summary === null) {
    return NONE;
  }
  return summary.uptoSeq;
}

function rawTokensAfter(entries: readonly EntryView[], afterSeq: number): number {
  let total = NONE;
  for (const entry of entries) {
    if (entry.seq > afterSeq) {
      total += tokensOf(entry.text);
    }
  }
  return total;
}

function buildChatWindow(input: Readonly<ChatWindowInput>): ChatWindow {
  const summaryLine = summaryLineOf(input);
  const summaryUpto = summaryUptoOf(input.summary);
  const pings = packPings(input, tokensOf(summaryLine ?? ""));
  const pushed = packNewest(input, summaryUpto, pings.usedTokens());
  const shown = new Set([...pings.shownList(), ...pushed.shownList()].map((entry) => entry.seq));
  const uptoSeq = Math.max(summaryUpto, ...shown);
  const skipped = skippedRange(input.entries, shown, uptoSeq);
  return {
    entryLines: pushed.lineList().toReversed(),
    mustSummarize:
      (skipped !== null && skipped.to > summaryUpto) ||
      rawTokensAfter(input.entries, summaryUpto) > PLAN_LOOP.chatBudgetTokens,
    pingLines: pings.lineList(),
    pingsIncluded: pings.shownList(),
    skipped,
    summaryLine,
    uptoSeq,
    usedTokens: pushed.usedTokens(),
  };
}

function skippedLineText(skipped: Readonly<SkippedRange>): string {
  return `messages ${String(skipped.from)}–${String(skipped.to)} not shown; use chat_search`;
}

export {
  CHARS_PER_TOKEN,
  SEPARATOR_CHARS,
  buildChatWindow,
  fitText,
  renderEntries,
  renderEntry,
  skippedLineText,
  tokensForChars,
  tokensOf,
};
export type { ChatWindow, EntryView };
