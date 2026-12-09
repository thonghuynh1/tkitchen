import type { AdvanceSummary, PlanRouterDeps, TriggerRoutingOutcome } from "./contract.ts";
import type { DispatcherTrigger, RunFinishedMeta } from "../../triggers/index.ts";
import type { PlanId, PlanState, WorkRun } from "../../plans/index.ts";
import { formatCleanNote, routerNoteId, shouldWakeJudge } from "./routing.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { advanceMechanicalPlan } from "./mechanical.ts";

const EMPTY_COUNT = 0;
const ROUTER_POLICY_VERSION = 1;
const ROUTER_RULE_ID = "plan-router-v1";
const ZERO_DELAY_MS = 0;

type ReadonlyDispatcherTrigger = Omit<Readonly<DispatcherTrigger>, "meta" | "threads"> & {
  readonly meta: Readonly<RunFinishedMeta>;
  readonly threads: readonly string[];
};

interface DispositionSpec {
  readonly at: string;
  readonly noteEntryId: ChatEntryId | null;
  readonly outcome: "handed_to_judge" | "noted";
  readonly trigger: ReadonlyDispatcherTrigger;
}

class PlanRouter {
  private readonly deps: PlanRouterDeps;
  private draining = false;
  private drainAgain = false;
  private drainScheduled = false;
  private stopped = false;
  private readonly pending = new Set<Promise<void>>();

  public constructor(deps: PlanRouterDeps) {
    this.deps = deps;
  }

  public advanceMechanical(planId: PlanId): AdvanceSummary {
    return advanceMechanicalPlan(this.deps, planId);
  }

  public onPlanWrite(planId: PlanId): AdvanceSummary {
    if (this.stopped) {
      return { applied: [], queued: [] };
    }
    return this.advanceMechanical(planId);
  }

  public onCardReleased(cardId: CardId): AdvanceSummary {
    const plan = this.deps.plans.openPlanFor(cardId);
    if (plan === null) {
      return { applied: [], queued: [] };
    }
    return this.onPlanWrite(plan.id);
  }

  public routeTrigger(trigger: ReadonlyDispatcherTrigger): TriggerRoutingOutcome {
    const { meta } = trigger;
    this.advanceMechanical(meta.planId);
    const state = this.deps.plans.loadState(meta.planId);
    const at = this.deps.clock.now().toISOString();

    if (shouldWakeJudge(meta, state, this.runOf(meta))) {
      return this.handToJudge(trigger, at);
    }
    return this.postCleanNote(trigger, state, at);
  }

  private runOf(meta: Readonly<RunFinishedMeta>): WorkRun | null {
    return this.deps.plans.listRuns(meta.planId).find((candidate) => candidate.id === meta.runId) ?? null;
  }

  public drain(): TriggerRoutingOutcome[] {
    if (!this.tryStartDrain()) {
      return [];
    }
    try {
      return this.drainLoop();
    } catch (error) {
      this.handleDrainError(error);
      return [];
    } finally {
      this.draining = false;
    }
  }

  public wake(): void {
    if (this.stopped) {
      return;
    }
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    if (this.drainScheduled) {
      return;
    }
    this.drainScheduled = true;
    const task = this.runScheduledDrain();
    this.pending.add(task);
  }

  public async idle(): Promise<void> {
    if (this.pending.size === EMPTY_COUNT) {
      return;
    }
    await Promise.allSettled(this.pending);
    await this.idle();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.drainScheduled = false;
    await this.idle();
  }

  private tryStartDrain(): boolean {
    if (this.stopped) {
      return false;
    }
    if (this.draining) {
      this.drainAgain = true;
      return false;
    }
    this.draining = true;
    return true;
  }

  private handToJudge(trigger: ReadonlyDispatcherTrigger, at: string): TriggerRoutingOutcome {
    const { meta } = trigger;
    try {
      this.recordDisposition({ at, noteEntryId: null, outcome: "handed_to_judge", trigger });
    } finally {
      this.deps.wakeJudge(meta.cardId);
    }
    return { noteEntryId: null, route: "handed_to_judge", runId: meta.runId };
  }

  private postCleanNote(
    trigger: ReadonlyDispatcherTrigger,
    state: PlanState | null,
    at: string,
  ): TriggerRoutingOutcome {
    const { meta } = trigger;
    const noteEntryId = routerNoteId(meta.runId);
    this.deps.notes.post({
      cardId: meta.cardId,
      id: noteEntryId,
      text: formatCleanNote(meta, state),
    });
    this.recordDisposition({ at, noteEntryId, outcome: "noted", trigger });
    return { noteEntryId, route: "noted", runId: meta.runId };
  }

  private recordDisposition(spec: DispositionSpec): void {
    const { meta } = spec.trigger;
    this.deps.triggers.insertDisposition({
      at: spec.at,
      consumer: "router",
      eventId: spec.trigger.id,
      filtered: false,
      handbacks: [],
      meta: {
        noteEntryId: spec.noteEntryId,
        planId: meta.planId,
        role: meta.role,
        runId: meta.runId,
        runOutcome: meta.outcome,
      },
      outcome: spec.outcome,
      outcomeEventId: null,
      policyVersion: ROUTER_POLICY_VERSION,
      ruleId: ROUTER_RULE_ID,
      thread: `board:${meta.cardId}`,
    });
  }

  private drainLoop(): TriggerRoutingOutcome[] {
    const outcomes: TriggerRoutingOutcome[] = [];
    do {
      this.drainAgain = false;
      outcomes.push(...this.drainBatch());
    } while (this.shouldContinueDrain());
    return outcomes;
  }

  private shouldContinueDrain(): boolean {
    return this.drainAgain && !this.stopped;
  }

  private drainBatch(): TriggerRoutingOutcome[] {
    const batch: TriggerRoutingOutcome[] = [];
    const triggers = this.deps.triggers.unhandledDispatcherTriggers();
    for (const trigger of triggers) {
      if (this.stopped) {
        break;
      }
      batch.push(this.routeTrigger(trigger));
    }
    return batch;
  }

  private handleDrainError(error: unknown): void {
    if (error instanceof ProcessCrash) {
      this.stopped = true;
      throw error;
    }
    if (this.deps.onError) {
      this.deps.onError(error);
    }
  }

  private async runScheduledDrain(): Promise<void> {
    const selfPromise = Promise.resolve();
    try {
      await this.deps.scheduler.sleep(ZERO_DELAY_MS);
      this.drainScheduled = false;
      if (!this.stopped) {
        this.drain();
      }
    } catch (error) {
      this.drainScheduled = false;
      this.handleDrainError(error);
    } finally {
      await selfPromise;
      this.pruneSettledPending();
    }
  }

  private pruneSettledPending(): void {
    if (this.pending.size > EMPTY_COUNT && !this.drainScheduled && !this.draining) {
      this.pending.clear();
    }
  }
}

export { PlanRouter };
export { formatCleanNote, routerNoteId, routerWorkId, shouldWakeJudge } from "./routing.ts";
