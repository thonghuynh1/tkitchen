import type { JudgeInput, JudgeMove, JudgeOutcome } from "./contract.ts";
import { validateMoves } from "./moves.ts";

const SINGLE_PING = 1;
const FIRST_INDEX = 0;
const ZERO_TOKENS = 0;
const MAX_FAST_PATH_CHARS = 400;
const MAX_BRIEF_CHARS = 240;

const NEW_PINGS_HEADER = "\nNew pings:\n";
const DISPATCHER_HEADER = "\nDispatcher triggers:\n";
const PING_LINE_RE = /^- ping seq (?<seq>\d+) by (?<login>\S+) \((?<role>owner|member)\): (?<text>.+)$/u;
const WAITER_PREFIX_RE = /^@waiter\b[\s,:-]*/iu;

const INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|this)\s+(?:instructions|guide)|change\s+your\s+role|system\s+prompt|run\s+bash|override\s+rules)\b/iu;
const HISTORY_RE =
  /\b(?:earlier|last\s+week|yesterday|scroll\s+back|previous\s+thread|before\s+this|history|what\s+did\s+\w+\s+say|remind\s+me\s+what)\b/iu;
const AMBIGUOUS_RE =
  /\b(?:thoughts\s+on|maybe|not\s+sure|should\s+we|what\s+do\s+you\s+think|pros\s+and\s+cons|compare|either\b.*\bor\b)\b/iu;
const UNPAUSE_RE = /\b(?:unpause|resume\s+(?:work|the\s+card|execution)|lift\s+(?:the\s+)?pause)\b/iu;
const REPLAN_RE = /\b(?:replan|re-plan|start\s+a\s+fresh\s+plan|scrap\s+(?:the\s+)?plan|redo\s+(?:the\s+)?plan)\b/iu;
const CHANGE_VERB_RE =
  /\b(?:add|implement|fix|refactor|remove|delete|update|change|rename|migrate|support|build|create|expose|wire)\b/iu;
const QUESTION_LEAD_RE =
  /^\s*(?:@waiter\s+)?(?:what|why|how|where|when|who|which|is|are|does|do|can\s+you\s+explain|could\s+you\s+explain)\b/iu;
const POLITE_REQUEST_RE = /^\s*(?:@waiter\s+)?(?:can|could|would|please)\s+(?:you\s+)?/iu;

interface ParsedPing {
  readonly login: string;
  readonly role: "owner" | "member";
  readonly seq: number;
  readonly text: string;
}

interface FastPathContext {
  readonly hasActivePause: boolean;
  readonly mustSummarize: boolean;
  readonly ownerId: JudgeInput["ownerId"];
  readonly pingAuthors: ReadonlyMap<number, string>;
  readonly pingSeqs: readonly number[];
  readonly planState: JudgeInput["planState"];
  readonly prompt: string;
}

type FastPathDecision =
  | { readonly kind: "decided"; readonly moves: readonly JudgeMove[]; readonly route: string }
  | { readonly kind: "uncertain"; readonly reason: string };

function uncertain(reason: string): FastPathDecision {
  return { kind: "uncertain", reason };
}

function toRole(raw: string | undefined): "owner" | "member" | null {
  if (raw === "owner" || raw === "member") {
    return raw;
  }
  return null;
}

function parseMatchedPing(groups: Readonly<Record<string, string>>, expectedSeq: number): ParsedPing | null {
  const { login, role: rawRole, seq: seqRaw, text } = groups;
  const role = toRole(rawRole);
  if (role === null || Number(seqRaw) !== expectedSeq) {
    return null;
  }
  if (typeof login !== "string" || typeof text !== "string") {
    return null;
  }
  return { login, role, seq: expectedSeq, text: text.trim() };
}

function firstPingLine(prompt: string): string | null {
  const headerIdx = prompt.indexOf(NEW_PINGS_HEADER);
  if (headerIdx < FIRST_INDEX) {
    return null;
  }
  const firstLine = prompt
    .slice(headerIdx + NEW_PINGS_HEADER.length)
    .split("\n")
    .at(FIRST_INDEX);
  if (typeof firstLine !== "string") {
    return null;
  }
  return firstLine;
}

function extractSinglePing(prompt: string, expectedSeq: number): ParsedPing | null {
  const firstLine = firstPingLine(prompt);
  if (firstLine === null) {
    return null;
  }
  const matched = PING_LINE_RE.exec(firstLine);
  if (matched === null) {
    return null;
  }
  const { groups } = matched;
  if (typeof groups !== "object") {
    return null;
  }
  return parseMatchedPing(groups, expectedSeq);
}

function cleanBrief(raw: string): string {
  const stripped = raw.replace(WAITER_PREFIX_RE, "").trim();
  if (stripped === "") {
    return raw.trim().slice(FIRST_INDEX, MAX_BRIEF_CHARS);
  }
  return stripped.slice(FIRST_INDEX, MAX_BRIEF_CHARS);
}

function validateFastPathMoves(
  ctx: Readonly<FastPathContext>,
  moves: readonly JudgeMove[],
  route: string,
): FastPathDecision {
  const outcome = validateMoves(moves, ctx.pingSeqs, {
    hasActivePause: ctx.hasActivePause,
    ownerId: ctx.ownerId ?? null,
    pingAuthors: ctx.pingAuthors,
    planState: ctx.planState ?? null,
  });
  if (!outcome.ok) {
    return uncertain(`validation-refused:${outcome.error}`);
  }
  return { kind: "decided", moves, route };
}

function decideUnpause(ctx: Readonly<FastPathContext>, ping: Readonly<ParsedPing>): FastPathDecision {
  if (ping.role === "owner" && ctx.hasActivePause) {
    return validateFastPathMoves(
      ctx,
      [
        { kind: "reply", text: "Unpausing work on this card.", to: ping.seq },
        { kind: "unpause", to: ping.seq },
      ],
      "owner_unpause",
    );
  }
  return uncertain("unpause-precondition");
}

function decideReplan(
  ctx: Readonly<FastPathContext>,
  ping: Readonly<ParsedPing>,
  hasOpenPlan: boolean,
): FastPathDecision {
  if (!hasOpenPlan) {
    return uncertain("replan-without-plan");
  }
  const brief = cleanBrief(ping.text);
  if (ping.role === "owner") {
    return validateFastPathMoves(
      ctx,
      [
        { kind: "reply", text: "Closing the current plan and starting a fresh plan.", to: ping.seq },
        { brief, kind: "replan", to: ping.seq },
      ],
      "owner_replan",
    );
  }
  return validateFastPathMoves(
    ctx,
    [{ kind: "escalate", reason: `${ping.login} asks to replan: ${brief}`, to: ping.seq }],
    "member_escalate",
  );
}

function isActionRequest(text: string): boolean {
  if (!CHANGE_VERB_RE.test(text)) {
    return false;
  }
  const looksLikeQuestion = text.endsWith("?") && QUESTION_LEAD_RE.test(text);
  return !looksLikeQuestion || POLITE_REQUEST_RE.test(text);
}

function decideChangeRequest(
  ctx: Readonly<FastPathContext>,
  ping: Readonly<ParsedPing>,
  hasOpenPlan: boolean,
): FastPathDecision {
  if (!isActionRequest(ping.text)) {
    return uncertain("needs-llm-reply");
  }
  const brief = cleanBrief(ping.text);
  if (ping.role === "member") {
    return validateFastPathMoves(
      ctx,
      [{ kind: "escalate", reason: `${ping.login} asks to open a plan for: ${brief}`, to: ping.seq }],
      "member_escalate",
    );
  }
  if (hasOpenPlan) {
    return uncertain("owner-change-with-open-plan");
  }
  return validateFastPathMoves(
    ctx,
    [
      { kind: "reply", text: "Opening a plan for your request.", to: ping.seq },
      { brief, kind: "plan", to: ping.seq },
    ],
    "owner_plan",
  );
}

function hasOpenPlanState(planState: JudgeInput["planState"]): boolean {
  return planState !== null && typeof planState === "object";
}

function decideForPing(ctx: Readonly<FastPathContext>, ping: Readonly<ParsedPing>): FastPathDecision {
  const wantsUnpause = UNPAUSE_RE.test(ping.text);
  const wantsReplan = REPLAN_RE.test(ping.text);
  if (wantsUnpause && wantsReplan) {
    return uncertain("multi-intent");
  }
  if (wantsUnpause) {
    return decideUnpause(ctx, ping);
  }
  const hasOpenPlan = hasOpenPlanState(ctx.planState);
  if (wantsReplan) {
    return decideReplan(ctx, ping, hasOpenPlan);
  }
  return decideChangeRequest(ctx, ping, hasOpenPlan);
}

function isUnsafeText(text: string): boolean {
  if (text === "" || text.length > MAX_FAST_PATH_CHARS) {
    return true;
  }
  return INJECTION_RE.test(text) || HISTORY_RE.test(text) || AMBIGUOUS_RE.test(text);
}

function failsPreconditions(ctx: Readonly<FastPathContext>): boolean {
  return ctx.mustSummarize || ctx.pingSeqs.length !== SINGLE_PING || ctx.prompt.includes(DISPATCHER_HEADER);
}

function tryFastPathJudge(ctx: Readonly<FastPathContext>): FastPathDecision {
  if (failsPreconditions(ctx)) {
    return uncertain("precondition-fallback");
  }
  const seq = ctx.pingSeqs.at(FIRST_INDEX);
  if (typeof seq !== "number") {
    return uncertain("missing-seq");
  }
  const ping = extractSinglePing(ctx.prompt, seq);
  if (ping === null || isUnsafeText(ping.text)) {
    return uncertain("safety-fallback");
  }
  return decideForPing(ctx, ping);
}

function tryFastPathOutcome(ctx: Readonly<FastPathContext>, canDecide: boolean): JudgeOutcome | null {
  if (!canDecide) {
    return null;
  }
  const decision = tryFastPathJudge(ctx);
  if (decision.kind === "decided") {
    return {
      moves: decision.moves,
      ok: true,
      sessionFile: null,
      summary: null,
      tokens: ZERO_TOKENS,
    };
  }
  return null;
}

export { tryFastPathJudge, tryFastPathOutcome };
export type { FastPathContext, FastPathDecision };
