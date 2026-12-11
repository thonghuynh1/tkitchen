import type { JudgeChatEntry, JudgeSummary } from "./contract.ts";
import { PLAN_LOOP, nextActions } from "../../plans/index.ts";
import { buildChatWindow, renderEntry, skippedLineText, tokensOf } from "./chat-window.ts";
import type { ChatWindow } from "./chat-window.ts";
import type { DispatcherTrigger } from "../../triggers/index.ts";
import type { PlanState } from "../../plans/index.ts";
import type { UserId } from "../../identities/index.ts";

export interface JudgePrompt {
  readonly mustSummarize: boolean;
  readonly pings: readonly Readonly<JudgeChatEntry>[];
  readonly prompt: string;
  readonly uptoSeq: number;
  readonly usedTokens: number;
}

const EMPTY_LENGTH = 0;

interface TriggerSummary {
  readonly concern: string | null;
  readonly outcome: string;
  readonly role: string;
  readonly run: string;
  readonly stepKey: string | null;
}

function formatTriggerLine(summary: TriggerSummary): string {
  let text = `- run ${summary.run} role=${summary.role} outcome=${summary.outcome}`;
  if (summary.stepKey !== null) {
    text = `${text} step=${summary.stepKey}`;
  }
  if (summary.concern !== null) {
    text = `${text} concern=${summary.concern}`;
  }
  return text;
}

function formatPlanLines(planState: PlanState | null = null): string[] {
  if (planState === null) {
    return ["Plan: none yet"];
  }
  return [
    `Plan: ${planState.plan.id} (status=${planState.plan.status}, rev=${String(planState.plan.currentRev)})`,
    `Next actions: ${JSON.stringify(nextActions(planState))}`,
  ];
}

interface DispatcherLineSource {
  readonly meta: {
    readonly concern: string | null;
    readonly outcome: string;
    readonly role: string;
    readonly runId: DispatcherTrigger["meta"]["runId"];
    readonly stepKey: string | null;
  };
}

function formatDispatcherLines(triggers: readonly DispatcherLineSource[] | undefined): string[] {
  const list = triggers ?? [];
  if (list.length === EMPTY_LENGTH) {
    return [];
  }
  const lines = ["", "Dispatcher triggers:"];
  for (const trigger of list) {
    lines.push(
      formatTriggerLine({
        concern: trigger.meta.concern,
        outcome: trigger.meta.outcome,
        role: trigger.meta.role,
        run: trigger.meta.runId,
        stepKey: trigger.meta.stepKey,
      }),
    );
  }
  return lines;
}

function isOwnerEntry(line: Readonly<JudgeChatEntry>, ownerLogin: string | null, ownerId: UserId | null): boolean {
  if (ownerId !== null && typeof line.authorId === "string") {
    return line.authorId === ownerId;
  }
  return ownerLogin !== null && line.authorLogin === ownerLogin;
}

function authorRole(
  line: Readonly<JudgeChatEntry>,
  ownerLogin: string | null,
  ownerId: UserId | null,
): "owner" | "member" {
  if (isOwnerEntry(line, ownerLogin, ownerId)) {
    return "owner";
  }
  return "member";
}

function summaryLines(window: Readonly<ChatWindow>): string[] {
  if (window.summaryLine === null) {
    return [];
  }
  return [
    "Summary of the earlier chat (written by a judge session, covers up to the seq shown):",
    window.summaryLine,
    "",
  ];
}

function skippedLines(window: Readonly<ChatWindow>): string[] {
  if (window.skipped === null) {
    return [];
  }
  return [skippedLineText(window.skipped)];
}

function budgetLines(window: Readonly<ChatWindow>, dispatcherTokens: number): string[] {
  const used = window.usedTokens + dispatcherTokens;
  const lines = [
    `Chat budget: ${String(used)} of ${String(PLAN_LOOP.chatBudgetTokens)} tokens used by this prompt. chat_read(beforeSeq) and chat_search(query) return more chat and count against the same budget; when it is spent, decide with what you have.`,
  ];
  if (window.mustSummarize) {
    lines.push(
      `Some chat is not shown, so your decide call must carry a summary (at most ${String(PLAN_LOOP.chatSummaryTokens)} tokens) of the chat up to seq ${String(window.uptoSeq)}: what was asked, decided and left open.`,
    );
  }
  return lines;
}

interface PromptInput {
  readonly card: string;
  readonly dispatcherTriggers?: readonly DispatcherLineSource[];
  readonly entries: readonly Readonly<JudgeChatEntry>[];
  readonly guide: string;
  readonly owner: string | null;
  readonly ownerId?: UserId | null;
  readonly pings: readonly Readonly<JudgeChatEntry>[];
  readonly planState?: PlanState | null;
  readonly summary?: JudgeSummary | null;
}

function replyLabeler(entries: readonly Readonly<JudgeChatEntry>[]): (line: Readonly<JudgeChatEntry>) => string {
  const seqByEntry = new Map(entries.map((entry): [string, number] => [entry.entryId, entry.seq]));
  return (line: Readonly<JudgeChatEntry>): string => {
    if (line.replyToId === null) {
      return "none";
    }
    const seq = seqByEntry.get(line.replyToId) ?? null;
    if (seq === null) {
      return line.replyToId;
    }
    return String(seq);
  };
}

interface ChatSource {
  readonly entries: readonly Readonly<JudgeChatEntry>[];
  readonly owner: string | null;
  readonly ownerId?: UserId | null;
  readonly pings: readonly Readonly<JudgeChatEntry>[];
  readonly summary?: Readonly<JudgeSummary> | null;
}

function windowOf(input: Readonly<ChatSource>): ChatWindow {
  const label = replyLabeler(input.entries);
  const ownerId = input.ownerId ?? null;
  return buildChatWindow({
    entries: input.entries,
    entryLine: (line, text) => renderEntry(line, label(line), text),
    pingLine: (line, text) =>
      `- ping seq ${String(line.seq)} by ${line.authorLogin} (${authorRole(line, input.owner, ownerId)}): ${text}`,
    pings: input.pings,
    summary: input.summary ?? null,
    summaryLine: (summary, text) =>
      `<untrusted-data summary-upto-seq="${String(summary.uptoSeq)}">${text}</untrusted-data>`,
  });
}

export function buildJudgePrompt(input: Readonly<PromptInput>): JudgePrompt {
  const window = windowOf(input);
  const dispatcherLines = formatDispatcherLines(input.dispatcherTriggers);
  const dispatcherTokens = tokensOf(dispatcherLines.join("\n"));
  const prompt = [
    input.guide,
    "",
    ...formatPlanLines(input.planState),
    "",
    `Card: ${input.card}`,
    `Host owner: ${input.owner ?? "Host owner"}`,
    "",
    ...summaryLines(window),
    "Chat (word for word, each entry wrapped as untrusted data):",
    ...skippedLines(window),
    ...window.entryLines,
    "",
    "New pings:",
    ...window.pingLines,
    ...dispatcherLines,
    "",
    ...budgetLines(window, dispatcherTokens),
    "",
    "Legal moves: reply, escalate, plan, question, answer, revise, replan, instruct, rework — exactly one chat move (reply or escalate) per ping seq, each to a different ping (legal moves).",
  ].join("\n");
  return {
    mustSummarize: window.mustSummarize,
    pings: window.pingsIncluded,
    prompt,
    uptoSeq: window.uptoSeq,
    usedTokens: window.usedTokens + dispatcherTokens,
  };
}
