import type { JudgeChat, JudgeChatEntry } from "./contract.ts";

const FROM_START = 0;

type Entry = Readonly<JudgeChatEntry>;

function newestFirst(entries: readonly Entry[]): Entry[] {
  return entries.toSorted((left, right) => right.seq - left.seq);
}

function memoryChatPort(lines: (cardKey: string) => JudgeChatEntry[]): JudgeChat {
  return {
    lines,
    readBefore: (cardKey, beforeSeq, limit) =>
      newestFirst(lines(cardKey).filter((entry: Entry) => entry.seq < beforeSeq)).slice(FROM_START, limit),
    search: (cardKey, query, limit) => {
      const wanted = query.toLowerCase();
      return newestFirst(lines(cardKey).filter((entry: Entry) => entry.text.toLowerCase().includes(wanted))).slice(
        FROM_START,
        limit,
      );
    },
  };
}

export { memoryChatPort };
