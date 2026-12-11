import type { BoardTrigger, DispatcherTrigger, JudgeDisposition, JudgeSessionRow } from "../../triggers/index.ts";
import type {
  JudgeChat,
  JudgeChatEntry,
  JudgeMove,
  JudgeOutcome,
  JudgeOwner,
  JudgeStore,
  JudgeSummary,
} from "./contract.ts";
import type { PlanId, PlanState } from "../../plans/index.ts";
import { parseCommittedMoves, serializeCommittedMoves } from "./moves.ts";
import type { JudgePrompt } from "./prompt.ts";
import type { PostedSession } from "./reply-poster.ts";
import type { Scheduler } from "../../platform/index.ts";
import { buildJudgePrompt } from "./prompt.ts";
import { buildSessionDispositions } from "./session-outbox.ts";
import { commitJudgment } from "./label-projection.ts";
import { withVisibleNote } from "./handback-note.ts";

const FIRST_ATTEMPT = 0;
const NEXT = 1;
const SUMMARY_RETRY_NOTE =
  "Your previous decide was refused: it did not carry a summary, and some chat is not shown. Decide again with a summary.";

interface PingRef {
  readonly id: BoardTrigger["id"];
  readonly meta: { readonly entryId: BoardTrigger["meta"]["entryId"]; readonly seq: number };
}

interface HandbackRef {
  readonly id: DispatcherTrigger["id"];
  readonly meta: {
    readonly concern: string | null;
    readonly outcome: string;
    readonly role: string;
    readonly runId: DispatcherTrigger["meta"]["runId"];
    readonly stepKey: string | null;
  };
}

interface PrepareDeps {
  readonly chat: Pick<JudgeChat, "lines">;
  readonly guide: string;
  readonly owner: JudgeOwner;
  readonly store: Pick<JudgeStore, "lastSummary">;
}

interface PrepareInput<TPing extends PingRef, THandback extends HandbackRef> {
  readonly cardKey: string;
  readonly dispatcherTriggers: readonly THandback[];
  readonly pings: readonly TPing[];
  readonly planState: PlanState | null;
}

interface PreparedSession<TPing extends PingRef> {
  readonly built: JudgePrompt;
  readonly linesBySeq: Map<number, JudgeChatEntry>;
  readonly pings: TPing[];
}

function planIdOfState(state: PlanState | null): PlanId | null {
  if (state === null) {
    return null;
  }
  return state.plan.id;
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function pingLinesOf(entries: readonly Readonly<JudgeChatEntry>[], pings: readonly PingRef[]): JudgeChatEntry[] | null {
  const byEntry = new Map(entries.map((line): [string, Readonly<JudgeChatEntry>] => [line.entryId, line]));
  const lines: JudgeChatEntry[] = [];
  for (const ping of pings) {
    const line = byEntry.get(ping.meta.entryId) ?? null;
    if (line === null) {
      return null;
    }
    lines.push(line);
  }
  return lines;
}

function prepareSession<TPing extends PingRef, THandback extends HandbackRef>(
  deps: Readonly<PrepareDeps>,
  input: Readonly<PrepareInput<TPing, THandback>>,
): PreparedSession<TPing> | null {
  const entries = deps.chat.lines(input.cardKey);
  const pingLines = pingLinesOf(entries, input.pings);
  if (pingLines === null) {
    return null;
  }
  const built = buildJudgePrompt({
    card: input.cardKey,
    dispatcherTriggers: input.dispatcherTriggers,
    entries,
    guide: deps.guide,
    owner: deps.owner.login(),
    ownerId: deps.owner.id ?? null,
    pings: pingLines,
    planState: input.planState,
    summary: deps.store.lastSummary(input.cardKey),
  });
  const included = new Set(built.pings.map((line: Readonly<JudgeChatEntry>) => line.entryId));
  return {
    built,
    linesBySeq: new Map(built.pings.map((line): [number, JudgeChatEntry] => [line.seq, line])),
    pings: input.pings.filter((ping) => included.has(ping.meta.entryId)),
  };
}

function missingSummaryOn(outcome: JudgeOutcome): boolean {
  if (outcome.ok) {
    return (outcome.summary ?? "").trim() === "";
  }
  return outcome.missingSummary === true;
}
interface SummaryAttempts {
  readonly aborted: () => boolean;
  readonly first: () => Promise<JudgeOutcome>;
  readonly required: boolean;
  readonly retry: () => Promise<JudgeOutcome>;
}

async function runWithSummary(attempts: Readonly<SummaryAttempts>): Promise<JudgeOutcome> {
  const first = await attempts.first();
  if (!attempts.required || !missingSummaryOn(first) || attempts.aborted()) {
    return first;
  }
  const second = await attempts.retry();
  if (!missingSummaryOn(second)) {
    return second;
  }
  return {
    detail: "decide carried no summary though chat was not shown",
    ok: false,
    reason: "no-decide",
    sessionFile: second.sessionFile,
  };
}

function retryPrompt(prompt: string): string {
  return `${prompt}\n\n${SUMMARY_RETRY_NOTE}`;
}

interface CommitDeps {
  readonly scheduler: Scheduler;
  readonly store: Pick<JudgeStore, "applyJudgment">;
}

interface CommitInput {
  readonly aborted: () => boolean;
  readonly cardKey: string;
  readonly checkGrant: () => boolean;
  readonly dispatchers: readonly HandbackRef[];
  readonly moves: readonly JudgeMove[];
  readonly now: () => Date;
  readonly pings: readonly PingRef[];
  readonly planId: PlanId | null;
  readonly sessionFile: string | null;
  readonly sessionKey: string;
  readonly summary: string | null;
  readonly tokens: number | null;
  readonly uptoSeq: number;
  readonly validate: (moves: readonly JudgeMove[]) => string | null;
}

interface CommitPlan {
  readonly moves: readonly JudgeMove[];
  readonly summary: JudgeSummary | null;
}

type CommitOutcome =
  | { readonly error: string; readonly status: "invalid" }
  | { readonly plan: CommitPlan; readonly status: "applied" }
  | { readonly status: "refused" };

function summaryOf(text: string | null, uptoSeq: number): JudgeSummary | null {
  const trimmed = (text ?? "").trim();
  if (trimmed === "") {
    return null;
  }
  return { text: trimmed, uptoSeq };
}

interface ApplyPlan {
  readonly dispositions: JudgeDisposition[];
  readonly summary: JudgeSummary | null;
  readonly triggerIds: string[];
}

function planApply(input: Readonly<CommitInput>, moves: readonly JudgeMove[]): ApplyPlan {
  return {
    dispositions: buildSessionDispositions({
      cardKey: input.cardKey,
      dispatcherTriggers: input.dispatchers,
      moves,
      now: input.now().toISOString(),
      pings: input.pings,
      sessionFile: input.sessionFile,
      sessionKey: input.sessionKey,
      tokens: input.tokens,
    }),
    summary: summaryOf(input.summary, input.uptoSeq),
    triggerIds: [...input.pings.map((ping) => ping.id), ...input.dispatchers.map((trigger) => trigger.id)],
  };
}

async function commitSession(deps: Readonly<CommitDeps>, input: Readonly<CommitInput>): Promise<CommitOutcome> {
  const invalid = input.validate(input.moves);
  if (invalid !== null) {
    return { error: invalid, status: "invalid" };
  }
  const moves = withVisibleNote(input.moves, input.dispatchers);
  const apply = planApply(input, moves);
  const applied = await commitJudgment(
    { scheduler: deps.scheduler },
    {
      aborted: input.aborted,
      applyAt: (commitAt: string): "applied" | "refused" => {
        if (!input.checkGrant()) {
          return "refused";
        }
        return deps.store.applyJudgment({
          dispositions: apply.dispositions,
          movesJson: serializeCommittedMoves(moves, input.planId),
          now: commitAt,
          planId: input.planId,
          sessionFile: input.sessionFile,
          sessionId: input.sessionKey,
          summary: apply.summary,
          token: input.sessionKey,
          tokens: input.tokens,
          triggerIds: apply.triggerIds,
        });
      },
      now: input.now,
    },
    FIRST_ATTEMPT,
  );
  if (applied === "refused") {
    return { status: "refused" };
  }
  return { plan: { moves, summary: apply.summary }, status: "applied" };
}

function summaryOfRow(row: Readonly<JudgeSessionRow>): JudgeSummary | null {
  if (row.summary === null || row.summaryUptoSeq === null) {
    return null;
  }
  return { text: row.summary, uptoSeq: row.summaryUptoSeq };
}
function replayableSession(
  row: Readonly<JudgeSessionRow>,
  linesBySeq: Map<number, JudgeChatEntry>,
): PostedSession | null {
  const committed = parseCommittedMoves(row.movesJson);
  if (committed === null) {
    return null;
  }
  return {
    cardKey: row.cardId,
    linesBySeq,
    moves: committed.moves,
    planId: row.planId ?? committed.planId,
    sessionKey: row.id,
    summary: summaryOfRow(row),
  };
}
function replayLines(chat: Pick<JudgeChat, "lines">, cardKey: string): Map<number, JudgeChatEntry> {
  return new Map(
    chat.lines(cardKey).map((line: Readonly<JudgeChatEntry>): [number, JudgeChatEntry] => [line.seq, line]),
  );
}
interface ReplayDeps {
  readonly chat: Pick<JudgeChat, "lines">;
  readonly isCurrent: () => boolean;
  readonly post: (session: PostedSession) => Promise<void>;
}
async function replayUnposted(
  deps: Readonly<ReplayDeps>,
  sessions: readonly Readonly<JudgeSessionRow>[],
): Promise<void> {
  const next = sessions[Symbol.iterator]().next();
  if (next.done === true || !deps.isCurrent()) {
    return;
  }
  const session = replayableSession(next.value, replayLines(deps.chat, next.value.cardId));
  if (session !== null) {
    await deps.post(session);
  }
  await replayUnposted(deps, sessions.slice(NEXT));
}

export { commitSession, errorDetail, planIdOfState, prepareSession, replayUnposted, retryPrompt, runWithSummary };
