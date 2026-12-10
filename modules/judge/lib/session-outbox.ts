import type { BoardTrigger, JudgeDisposition } from "../../triggers/index.ts";
import type { JudgeChatEntry, JudgeChatMove, JudgeMove, JudgeOwner, JudgeReplies } from "./contract.ts";
import { escalatedText } from "./label-projection.ts";
import { isChatMove } from "./moves.ts";
import { waiterReplyId } from "./reply-id.ts";

const TOP_LEVEL_TO = 0;
const POLICY_VERSION = 1;

interface CardTriggerRef {
  readonly meta: { readonly cardId: BoardTrigger["meta"]["cardId"] };
}

interface CardBatch<TPing, TDispatcher> {
  readonly dispatcherTriggers: TDispatcher[];
  readonly pings: TPing[];
}

function groupTriggersByCard<TPing extends CardTriggerRef, TDispatcher extends CardTriggerRef>(
  pings: readonly TPing[],
  dispatcherTriggers: readonly TDispatcher[],
): Map<string, CardBatch<TPing, TDispatcher>> {
  const byCard = new Map<string, CardBatch<TPing, TDispatcher>>();
  for (const ping of pings) {
    const batch = byCard.get(ping.meta.cardId) ?? { dispatcherTriggers: [], pings: [] };
    batch.pings.push(ping);
    byCard.set(ping.meta.cardId, batch);
  }
  for (const trigger of dispatcherTriggers) {
    const batch = byCard.get(trigger.meta.cardId) ?? { dispatcherTriggers: [], pings: [] };
    batch.dispatcherTriggers.push(trigger);
    byCard.set(trigger.meta.cardId, batch);
  }
  return byCard;
}

interface PingDispositionRef {
  readonly id: BoardTrigger["id"];
  readonly meta: { readonly seq: number };
}

interface DispatcherDispositionRef {
  readonly id: BoardTrigger["id"];
}

interface SessionDispositionsInput {
  readonly cardKey: string;
  readonly dispatcherTriggers: readonly DispatcherDispositionRef[];
  readonly moves: readonly JudgeMove[];
  readonly now: string;
  readonly pings: readonly PingDispositionRef[];
  readonly sessionFile: string | null;
  readonly sessionKey: string;
  readonly tokens: number | null;
}

function dispositionRecord(
  input: SessionDispositionsInput,
  triggerKey: string,
  outcome: "replied" | "escalated",
): JudgeDisposition {
  return {
    at: input.now,
    consumer: "judge",
    eventId: triggerKey,
    filtered: false,
    handbacks: [],
    meta: { judgmentId: input.sessionKey, sessionFile: input.sessionFile, tokens: input.tokens },
    outcome,
    outcomeEventId: null,
    policyVersion: POLICY_VERSION,
    ruleId: "judge-v1",
    thread: `board:${input.cardKey}`,
  };
}

function outcomeForChatMove(move: JudgeChatMove): "replied" | "escalated" {
  if (move.kind === "reply") {
    return "replied";
  }
  return "escalated";
}

function dispatcherOutcomeFor(chatMoves: readonly JudgeChatMove[]): "replied" | "escalated" {
  if (chatMoves.some((move) => move.kind === "escalate")) {
    return "escalated";
  }
  return "replied";
}

function buildPingDispositions(
  input: SessionDispositionsInput,
  chatMoves: readonly JudgeChatMove[],
): JudgeDisposition[] {
  const bySeq = new Map<number, PingDispositionRef>();
  for (const ping of input.pings) {
    bySeq.set(ping.meta.seq, ping);
  }
  const dispositions: JudgeDisposition[] = [];
  for (const move of chatMoves) {
    const ping = bySeq.get(move.to) ?? null;
    if (ping !== null) {
      dispositions.push(dispositionRecord(input, ping.id, outcomeForChatMove(move)));
    }
  }
  return dispositions;
}

function buildSessionDispositions(input: SessionDispositionsInput): JudgeDisposition[] {
  const chatMoves = input.moves.filter((move) => isChatMove(move));
  const dispositions = buildPingDispositions(input, chatMoves);
  const dispatcherOutcome = dispatcherOutcomeFor(chatMoves);
  for (const trigger of input.dispatcherTriggers) {
    dispositions.push(dispositionRecord(input, trigger.id, dispatcherOutcome));
  }
  return dispositions;
}

function replyTextFor(move: JudgeChatMove, line: Readonly<JudgeChatEntry> | null, owner: Readonly<JudgeOwner>): string {
  if (line === null) {
    if (move.kind === "escalate") {
      return move.reason;
    }
    return move.text;
  }
  if (move.kind === "escalate") {
    return escalatedText({
      authorLogin: line.authorLogin,
      ownerLogin: owner.login(),
      reason: move.reason,
      replyToId: line.replyToId,
    });
  }
  if (line.replyToId === null) {
    return move.text;
  }
  return `@${line.authorLogin} ${move.text}`;
}

function resolveChatEntry(
  move: JudgeChatMove,
  linesBySeq: ReadonlyMap<number, Readonly<JudgeChatEntry>>,
): Readonly<JudgeChatEntry> | null {
  if (move.to === TOP_LEVEL_TO) {
    return null;
  }
  const line = linesBySeq.get(move.to) ?? null;
  if (line === null) {
    throw new Error(`no chat entry for ping ${String(move.to)}`);
  }
  return line;
}

function replyToIdFor(line: Readonly<JudgeChatEntry> | null): string | null {
  if (line === null) {
    return null;
  }
  return line.replyToId ?? line.entryId;
}

function postChatMoves(input: {
  readonly cardKey: string;
  readonly linesBySeq: ReadonlyMap<number, Readonly<JudgeChatEntry>>;
  readonly moves: readonly JudgeMove[];
  readonly owner: Readonly<JudgeOwner>;
  readonly replies: Readonly<JudgeReplies>;
  readonly sessionKey: string;
}): { readonly archived: boolean; readonly chatMoves: readonly JudgeChatMove[] } {
  const chatMoves = input.moves.filter((move) => isChatMove(move));
  for (const [index, move] of chatMoves.entries()) {
    const line = resolveChatEntry(move, input.linesBySeq);
    const posted = input.replies.post({
      cardId: input.cardKey,
      id: waiterReplyId(input.sessionKey, index),
      replyToId: replyToIdFor(line),
      text: replyTextFor(move, line, input.owner),
    });
    if (posted === "archived") {
      return { archived: true, chatMoves };
    }
  }
  return { archived: false, chatMoves };
}

function pingAuthorsOf(linesBySeq: ReadonlyMap<number, Readonly<JudgeChatEntry>>): ReadonlyMap<number, string> {
  const authors = new Map<number, string>();
  for (const [seq, line] of linesBySeq) {
    if (typeof line.authorId === "string") {
      authors.set(seq, line.authorId);
    }
  }
  return authors;
}

export { buildSessionDispositions, groupTriggersByCard, pingAuthorsOf, postChatMoves };
