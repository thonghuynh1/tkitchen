import type { JudgeChatEntry } from "./contract.ts";

export type JudgePromptOutcome = { ok: true; prompt: string } | { ok: false; reason: "chat too long for the waiter" };

const RESERVED_TOKENS = 20_000;
const CHARS_PER_TOKEN = 4;

export function buildJudgePrompt(input: {
  guide: string;
  card: string;
  entries: JudgeChatEntry[];
  pings: JudgeChatEntry[];
  owner: string | null;
  contextWindow: number;
}): JudgePromptOutcome {
  const entries = [...input.entries].sort((a, b) => a.seq - b.seq);
  const pings = [...input.pings].sort((a, b) => a.seq - b.seq);
  const seqByEntry = new Map<string, number>();
  for (const entry of entries) seqByEntry.set(entry.entryId, entry.seq);
  const replySeq = (line: JudgeChatEntry): string => {
    if (line.replyToId === null) return "none";
    const seq = seqByEntry.get(line.replyToId);
    return seq === undefined ? line.replyToId : String(seq);
  };
  const entryLines = entries.map(
    (line) =>
      '<untrusted-data seq="' +
      String(line.seq) +
      '" author="' +
      line.authorLogin +
      '" at="' +
      line.at +
      '" reply-to="' +
      replySeq(line) +
      '">' +
      line.text +
      "</untrusted-data>",
  );
  const pingLines = pings.map(
    (line) => "- ping seq " + String(line.seq) + " by " + line.authorLogin + ": " + line.text,
  );
  const prompt = [
    input.guide,
    "",
    "Plan: none yet",
    "",
    "Card: " + input.card,
    "Host owner: " + (input.owner ?? "Host owner"),
    "",
    "Chat (word for word, each entry wrapped as untrusted data):",
    ...entryLines,
    "",
    "New pings:",
    ...pingLines,
    "",
    "Legal moves: reply { to, text } or escalate { to, reason } — exactly one move per ping seq, each to a different ping (legal moves).",
  ].join("\n");
  if (prompt.length / CHARS_PER_TOKEN > input.contextWindow - RESERVED_TOKENS) {
    return { ok: false, reason: "chat too long for the waiter" };
  }
  return { ok: true, prompt };
}
