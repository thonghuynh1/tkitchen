import type { DispatcherTrigger } from "../../triggers/index.ts";
import type { JudgeChatEntry } from "./contract.ts";
import type { PlanState } from "../../plans/index.ts";
import type { UserId } from "../../identities/index.ts";
import { nextActions } from "../../plans/index.ts";

export type JudgePromptOutcome = { ok: true; prompt: string } | { ok: false; reason: "chat too long for the waiter" };

const RESERVED_TOKENS = 20_000;
const CHARS_PER_TOKEN = 4;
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

function formatDispatcherLines(triggers: readonly DispatcherTrigger[] | undefined): string[] {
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

export function buildJudgePrompt(input: {
  guide: string;
  card: string;
  entries: JudgeChatEntry[];
  pings: JudgeChatEntry[];
  owner: string | null;
  ownerId?: UserId | null;
  contextWindow: number;
  planState?: PlanState | null;
  dispatcherTriggers?: readonly DispatcherTrigger[];
}): JudgePromptOutcome {
  const entries = [...input.entries].sort((a: Readonly<JudgeChatEntry>, b: Readonly<JudgeChatEntry>) => a.seq - b.seq);
  const pings = [...input.pings].sort((a: Readonly<JudgeChatEntry>, b: Readonly<JudgeChatEntry>) => a.seq - b.seq);
  const seqByEntry = new Map<string, number>();
  for (const entry of entries) seqByEntry.set(entry.entryId, entry.seq);
  const replySeq = (line: Readonly<JudgeChatEntry>): string => {
    if (line.replyToId === null) return "none";
    const seq = seqByEntry.get(line.replyToId) ?? null;
    if (seq === null) {
      return line.replyToId;
    }
    return String(seq);
  };
  const ownerId = input.ownerId ?? null;
  const entryLines = entries.map(
    (line: Readonly<JudgeChatEntry>) =>
      `<untrusted-data seq="${String(line.seq)}" author="${line.authorLogin}" at="${line.at}" reply-to="${replySeq(line)}">${line.text}</untrusted-data>`,
  );
  const pingLines = pings.map(
    (line: Readonly<JudgeChatEntry>) =>
      `- ping seq ${String(line.seq)} by ${line.authorLogin} (${authorRole(line, input.owner, ownerId)}): ${line.text}`,
  );
  const planLines = formatPlanLines(input.planState);
  const dispatcherLines = formatDispatcherLines(input.dispatcherTriggers);
  const prompt = [
    input.guide,
    "",
    ...planLines,
    "",
    `Card: ${input.card}`,
    `Host owner: ${input.owner ?? "Host owner"}`,
    "",
    "Chat (word for word, each entry wrapped as untrusted data):",
    ...entryLines,
    "",
    "New pings:",
    ...pingLines,
    ...dispatcherLines,
    "",
    "Legal moves: reply, escalate, plan, question, answer, revise, replan, instruct, rework — exactly one chat move (reply or escalate) per ping seq, each to a different ping (legal moves).",
  ].join("\n");
  if (prompt.length / CHARS_PER_TOKEN > input.contextWindow - RESERVED_TOKENS) {
    return { ok: false, reason: "chat too long for the waiter" };
  }
  return { ok: true, prompt };
}
