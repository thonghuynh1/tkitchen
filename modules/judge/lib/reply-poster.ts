import type { Clock, Scheduler } from "../../platform/index.ts";
import type {
  JudgeChatEntry,
  JudgeMove,
  JudgeOwner,
  JudgePlans,
  JudgeReplies,
  JudgeStore,
  JudgeSummary,
} from "./contract.ts";
import type { PlanId } from "../../plans/index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { postChatMoves } from "./session-outbox.ts";
import { replayPlanMoves } from "./plan-outbox.ts";
import { retryDelay } from "./label-projection.ts";

const FIRST_ATTEMPT = 0;
const ATTEMPT_STEP = 1;

interface PostedSession {
  readonly cardKey: string;
  readonly linesBySeq: ReadonlyMap<number, JudgeChatEntry>;
  readonly moves: readonly JudgeMove[];
  readonly planId?: PlanId | null | undefined;
  readonly sessionKey: string;
  readonly summary: JudgeSummary | null;
}

interface PosterHost {
  readonly crashed: () => boolean;
  readonly generation: () => number;
  readonly noteError: (error: unknown) => void;
  readonly released: (cardKey: string) => void;
  readonly stopped: () => boolean;
  readonly track: (task: Promise<void>) => void;
}

interface ReplyPosterDeps {
  readonly clock: Clock;
  readonly host: PosterHost;
  readonly owner: JudgeOwner;
  readonly plans: JudgePlans | undefined;
  readonly project: (cardKey: string, entryKey: string) => void;
  readonly replies: JudgeReplies;
  readonly scheduler: Scheduler;
  readonly store: Pick<JudgeStore, "markPosted" | "saveSummary">;
}

interface DeferredWake {
  readonly fire: () => void;
  readonly plans: JudgePlans | undefined;
}

function deferWake(plans: JudgePlans | undefined): DeferredWake {
  const port = plans ?? null;
  let queued = false;
  function fire(): void {
    if (queued && port !== null && typeof port.onWorkQueued === "function") {
      port.onWorkQueued();
    }
  }
  if (port === null) {
    return { fire, plans };
  }
  return {
    fire,
    plans: {
      ...port,
      onWorkQueued: (): void => {
        queued = true;
      },
    },
  };
}

class ReplyPoster {
  private readonly attempts = new Map<string, number>();
  private readonly deps: ReplyPosterDeps;

  public constructor(deps: ReplyPosterDeps) {
    this.deps = deps;
  }

  public async post(session: PostedSession): Promise<void> {
    if (this.deps.host.crashed()) {
      return;
    }
    try {
      this.postOnce(session);
    } catch (error) {
      this.retryAfter(error, session);
      return;
    }
    this.deps.host.released(session.cardKey);
  }

  private postOnce(session: PostedSession): void {
    const wake = deferWake(this.deps.plans);
    try {
      this.commitAndPost(session, wake.plans);
    } finally {
      wake.fire();
    }
  }

  private commitAndPost(session: PostedSession, plans: JudgePlans | undefined): void {
    const { cardKey, linesBySeq, moves, planId, sessionKey } = session;
    const { owner, replies } = this.deps;
    const now = this.deps.clock.now().toISOString();
    replayPlanMoves({ at: now, cardKey, linesBySeq, moves, owner, planId, plans, replies, sessionKey });
    const posted = postChatMoves({ cardKey, linesBySeq, moves, owner, replies, sessionKey });
    if (posted.archived) {
      this.record(session, "suppressed", now);
      return;
    }
    this.recordPosted(session, now);
    this.project(session, posted.chatMoves);
  }

  private recordPosted(session: PostedSession, at: string): void {
    this.saveSummary(session, at);
    this.record(session, "posted", at);
  }

  private saveSummary(session: PostedSession, at: string): void {
    if (session.summary !== null) {
      this.deps.store.saveSummary({
        at,
        cardKey: session.cardKey,
        sessionKey: session.sessionKey,
        summary: session.summary,
      });
    }
  }

  private record(session: PostedSession, kind: "posted" | "suppressed", at: string): void {
    this.deps.store.markPosted(session.sessionKey, kind, at);
    this.attempts.delete(session.sessionKey);
  }

  private project(session: PostedSession, chatMoves: readonly { readonly to: number }[]): void {
    for (const move of chatMoves) {
      const line = session.linesBySeq.get(move.to) ?? null;
      if (line !== null) {
        this.deps.project(session.cardKey, line.entryId);
      }
    }
  }

  private retryAfter(error: unknown, session: PostedSession): void {
    const { host } = this.deps;
    if (error instanceof ProcessCrash) {
      host.noteError(error);
      throw error;
    }
    if (host.stopped()) {
      return;
    }
    const attempts = (this.attempts.get(session.sessionKey) ?? FIRST_ATTEMPT) + ATTEMPT_STEP;
    this.attempts.set(session.sessionKey, attempts);
    host.track(this.retryLater(session, retryDelay(attempts - ATTEMPT_STEP), host.generation()));
  }

  private async retryLater(session: PostedSession, delayMs: number, generation: number): Promise<void> {
    try {
      await this.deps.scheduler.sleep(delayMs);
      if (this.deps.host.stopped() || generation !== this.deps.host.generation()) {
        return;
      }
      await this.post(session);
    } catch (error) {
      this.deps.host.noteError(error);
    }
  }
}

export { ReplyPoster };
export type { PostedSession };
