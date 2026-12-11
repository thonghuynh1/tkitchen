import { SEPARATOR_CHARS, fitText, renderEntries, renderEntry, tokensForChars, tokensOf } from "./chat-window.ts";
import type { EntryView } from "./chat-window.ts";
import { PLAN_LOOP } from "../../plans/index.ts";

const NONE = 0;
const MIN_ROOM_TOKENS = 16;

interface FitPageEntry {
  readonly renderedLength: number;
  readonly text: string;
}

function fitPageEntry(entry: EntryView, capTokens: number): FitPageEntry {
  function render(text: string): string {
    return renderEntry(entry, entry.replyToId ?? "none", text);
  }
  const text = fitText(render, entry.text, capTokens);
  return { renderedLength: render(text).length, text };
}

class PageBuilder {
  private readonly entries: EntryView[] = [];
  private readonly pageTokens: number;
  private chars = NONE;

  public constructor(pageTokens: number) {
    this.pageTokens = pageTokens;
  }

  public add(entry: EntryView): boolean {
    const separator = this.separatorChars();
    const room = this.pageTokens - tokensForChars(this.chars + separator);
    if (room < MIN_ROOM_TOKENS) {
      return false;
    }
    const fit = fitPageEntry(entry, Math.min(PLAN_LOOP.chatEntryTokens, room));
    if (tokensForChars(this.chars + separator + fit.renderedLength) > this.pageTokens) {
      return false;
    }
    this.entries.unshift({ ...entry, text: fit.text });
    this.chars += separator + fit.renderedLength;
    return true;
  }

  public page(): readonly EntryView[] {
    return this.entries;
  }

  public tokens(): number {
    return tokensOf(renderEntries(this.entries));
  }

  private separatorChars(): number {
    if (this.entries.length === NONE) {
      return NONE;
    }
    return SEPARATOR_CHARS;
  }
}

interface CollectedPage {
  readonly page: readonly EntryView[];
  readonly tokens: number;
}

function collectPage(newestFirst: readonly EntryView[], pageTokens: number): CollectedPage {
  const builder = new PageBuilder(pageTokens);
  for (const entry of newestFirst) {
    if (!builder.add(entry)) {
      break;
    }
  }
  return { page: builder.page(), tokens: builder.tokens() };
}

export { collectPage };
