import type { BoardTrigger, PingAnswerRow, PingAnswerState } from "../../triggers/index.ts";
import type { JudgeLabels } from "./contract.ts";
import { ProcessCrash } from "../../platform/index.ts";
import type { Scheduler } from "../../platform/index.ts";

interface LabelWrite {
  readonly answer: "thinking" | "replied" | "not_answered" | null;
  readonly reason: string | null;
}

interface LabelProjectorDeps {
  readonly eligiblePings: () => BoardTrigger[];
  readonly generation: () => number;
  readonly isLiveCard: (cardKey: string) => boolean;
  readonly labels: JudgeLabels;
  readonly noteError: (error: unknown) => void;
  readonly pingAnswers: () => PingAnswerRow[];
  readonly scheduler: Scheduler;
  readonly stopped: () => boolean;
}

const REPLY_DELAY_FIRST_MS = 1000;
const REPLY_DELAY_SECOND_MS = 2000;
const REPLY_DELAY_THIRD_MS = 4000;
const REPLY_DELAY_FOURTH_MS = 8000;
const REPLY_DELAYS_MS: readonly number[] = [
  REPLY_DELAY_FIRST_MS,
  REPLY_DELAY_SECOND_MS,
  REPLY_DELAY_THIRD_MS,
  REPLY_DELAY_FOURTH_MS,
];
const REPLY_STEADY_DELAY_MS = 30_000;
const FIRST_ATTEMPT = 0;
const ATTEMPT_STEP = 1;

function retryDelay(attempt: number): number {
  return REPLY_DELAYS_MS[attempt] ?? REPLY_STEADY_DELAY_MS;
}

function labelWriteFor(state: PingAnswerState, posted: boolean, reason: string | null): LabelWrite {
  if (state === "judged") {
    if (posted) {
      return { answer: "replied", reason: null };
    }
    return { answer: "thinking", reason: null };
  }
  if (state === "not_answered") {
    return { answer: "not_answered", reason };
  }
  return { answer: "thinking", reason: null };
}

interface RetryDeps {
  readonly generation: () => number;
  readonly noteError: (error: unknown) => void;
  readonly scheduler: Scheduler;
}

async function retryUntil(task: () => boolean, deps: RetryDeps): Promise<void> {
  const generation = deps.generation();
  async function attemptRun(attempt: number): Promise<void> {
    try {
      await deps.scheduler.sleep(retryDelay(attempt));
    } catch (error) {
      deps.noteError(error);
      return;
    }
    if (generation !== deps.generation()) {
      return;
    }
    if (task()) {
      return;
    }
    await attemptRun(attempt + ATTEMPT_STEP);
  }
  try {
    await attemptRun(FIRST_ATTEMPT);
  } catch (error) {
    deps.noteError(error);
  }
}

function escalatedText(args: {
  readonly authorLogin: string;
  readonly ownerLogin: string | null;
  readonly reason: string;
  readonly replyToId: string | null;
}): string {
  let ownerTag = "Host owner: ";
  if (args.ownerLogin !== null) {
    ownerTag = `@${args.ownerLogin} `;
  }
  if (args.replyToId === null) {
    return `${ownerTag}${args.reason}`;
  }
  return `@${args.authorLogin} ${ownerTag}${args.reason}`;
}

class LabelProjector {
  private readonly deps: LabelProjectorDeps;
  private readonly attempts = new Map<string, number>();
  private retryTask: Promise<void> | null = null;

  public constructor(deps: LabelProjectorDeps) {
    this.deps = deps;
  }

  public async deadlineState(promise: Promise<void> | null): Promise<"fired" | "pending" | "crashed"> {
    if (promise === null) {
      return "pending";
    }
    const fired = (async (): Promise<"fired"> => {
      await promise;
      return "fired";
    })();
    const pending = (async (): Promise<"pending"> => {
      await Promise.resolve();
      return "pending";
    })();
    try {
      return await Promise.race([fired, pending]);
    } catch (error) {
      this.deps.noteError(error);
      return "crashed";
    }
  }

  public project(cardKey: string, entryKey: string, write: LabelWrite): void {
    try {
      this.deps.labels.setAnswer(cardKey, entryKey, write.answer, write.reason);
      this.attempts.delete(`${cardKey}\n${entryKey}`);
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      this.scheduleRetry(cardKey, entryKey);
    }
  }

  public rebuildAll(): void {
    const answered = this.rebuildAnswers();
    this.rebuildEligible(answered);
  }

  private rebuildAnswers(): Set<string> {
    const answered = new Set<string>();
    for (const row of this.deps.pingAnswers()) {
      if (this.deps.isLiveCard(row.cardId)) {
        answered.add(row.triggerId);
        this.project(row.cardId, row.entryId, labelWriteFor(row.state, row.posted, row.reason));
      }
    }
    return answered;
  }

  private rebuildEligible(answered: ReadonlySet<string>): void {
    for (const ping of this.deps.eligiblePings()) {
      if (!answered.has(ping.id) && this.deps.isLiveCard(ping.meta.cardId)) {
        this.project(ping.meta.cardId, ping.meta.entryId, { answer: null, reason: null });
      }
    }
  }

  public reproject(cardKey: string, entryKey: string): void {
    let found: PingAnswerRow | null = null;
    for (const answer of this.deps.pingAnswers()) {
      if (answer.cardId === cardKey && answer.entryId === entryKey) {
        found = answer;
      }
    }
    if (found === null) {
      this.project(cardKey, entryKey, { answer: null, reason: null });
      return;
    }
    this.project(cardKey, entryKey, labelWriteFor(found.state, found.posted, found.reason));
  }

  private scheduleRetry(cardKey: string, entryKey: string): void {
    const key = `${cardKey}\n${entryKey}`;
    const attempt = this.attempts.get(key) ?? FIRST_ATTEMPT;
    this.attempts.set(key, attempt + ATTEMPT_STEP);
    this.retryTask = this.retryAfter({
      cardKey,
      delay: retryDelay(attempt),
      entryKey,
      generation: this.deps.generation(),
    });
  }

  private async retryAfter(args: {
    readonly cardKey: string;
    readonly delay: number;
    readonly entryKey: string;
    readonly generation: number;
  }): Promise<void> {
    try {
      await this.deps.scheduler.sleep(args.delay);
      if (this.deps.stopped() || args.generation !== this.deps.generation()) {
        return;
      }
      this.reproject(args.cardKey, args.entryKey);
    } catch (error) {
      this.deps.noteError(error);
    }
  }
}

interface CommitRequest {
  readonly aborted: () => boolean;
  readonly applyAt: (now: string) => "applied" | "refused";
  readonly now: () => Date;
}

async function commitJudgment(
  deps: { readonly scheduler: Scheduler },
  request: CommitRequest,
  attempt: number,
): Promise<"applied" | "refused"> {
  try {
    return request.applyAt(request.now().toISOString());
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    await deps.scheduler.sleep(retryDelay(attempt));
    if (request.aborted()) {
      throw error;
    }
    return commitJudgment(deps, request, attempt + ATTEMPT_STEP);
  }
}

export { LabelProjector, commitJudgment, escalatedText, retryDelay, retryUntil };
