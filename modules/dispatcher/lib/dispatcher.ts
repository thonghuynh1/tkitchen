import type { DispatcherDeps, RunSpec } from "./contract.ts";
import type { RunId, WorkRun } from "../../plans/index.ts";
import { followOneRun, pauseForFailure } from "./dispatcher-follow.ts";
import type { EndedRun } from "./dispatcher-follow.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { specFor } from "./run-spec.ts";

const ROUND_INTERVAL_MS = 60_000;

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "unknown error";
}

class Dispatcher {
  private readonly deps: DispatcherDeps;
  private readonly notedRuns = new Set<RunId>();
  private again = false;
  private inFlight: Promise<void> | null = null;
  private stopped = true;
  private timer: Promise<void> | null = null;

  public constructor(deps: DispatcherDeps) {
    this.deps = deps;
  }

  public async start(): Promise<void> {
    this.startupSweep();
    this.stopped = false;
    this.timer = this.keepTime();
    await this.wake();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await this.inFlight;
  }

  public async wake(): Promise<void> {
    if (this.stopped) {
      return;
    }
    try {
      await this.round();
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      this.deps.onError(error);
    }
  }

  public async round(): Promise<void> {
    if (this.inFlight !== null) {
      this.again = true;
      await this.inFlight;
      return;
    }
    this.inFlight = this.drain();
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  public startupSweep(): void {
    this.deps.store.failOrphanedRuns(this.stamp());
    this.announceEnded();
  }

  private async keepTime(): Promise<void> {
    try {
      await this.deps.scheduler.sleep(ROUND_INTERVAL_MS);
      if (!this.stopped) {
        await this.wake();
        this.timer = this.keepTime();
      }
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      this.deps.onError(error);
    }
  }

  private async drain(): Promise<void> {
    this.again = false;
    await this.runRound();
    if (this.wantsAnotherRound()) {
      await this.drain();
    }
  }

  private wantsAnotherRound(): boolean {
    return this.again;
  }

  private stamp(): string {
    return this.deps.clock.now().toISOString();
  }

  private async runRound(): Promise<void> {
    const ended = await this.follow();
    this.release(ended);
    this.announceEnded();
    await this.claimAndLaunch();
  }

  private async follow(): Promise<readonly EndedRun[]> {
    const active = this.deps.store.listActiveRuns();
    const outcomes = await Promise.all(
      active.map(async (run): Promise<EndedRun | null> => followOneRun(this.deps, this.notedRuns, run)),
    );
    return outcomes.filter((item): item is EndedRun => item !== null);
  }

  private finishFailedRun(run: WorkRun, concern: string, rawError: string | null): void {
    const pause = pauseForFailure(this.deps, { concern, rawError, run });
    this.deps.store.finishRunAndPause({
      at: this.stamp(),
      concern,
      outcome: "failed",
      pause,
      runId: run.id,
    });
    this.notedRuns.delete(run.id);
  }

  private release(ended: readonly EndedRun[]): void {
    for (const item of ended) {
      this.finishFailedRun(item.run, item.concern, item.errorText);
    }
  }

  private announceEnded(): void {
    for (const run of this.deps.store.listRunsToAnnounce()) {
      this.announce(run);
    }
  }

  private announce(run: WorkRun): void {
    const plan = this.deps.store.load(run.planId);
    if (plan === null) {
      return;
    }
    this.deps.announcer.announce({
      at: this.stamp(),
      cardId: plan.cardId,
      concern: run.concern,
      machine: this.deps.machine,
      outcome: run.outcome ?? "failed",
      planId: run.planId,
      role: run.role,
      runId: run.id,
      stepKey: run.stepKey,
      workId: run.workId,
    });
    this.markEmitted(run);
  }

  private markEmitted(run: WorkRun): void {
    let firstEmit = true;
    try {
      firstEmit = this.deps.store.markTriggerEmitted(run.id, this.stamp());
    } finally {
      if (firstEmit) {
        this.deps.onTrigger();
      }
    }
  }

  private async claimAndLaunch(): Promise<void> {
    const { runId, token } = this.deps.mint();
    const claimed = this.deps.store.claimNextWork({
      at: this.stamp(),
      maxRuns: this.deps.maxRuns,
      runId,
      token,
    });
    if (claimed.kind !== "claimed") {
      return;
    }
    await this.launch(
      claimed.run,
      specFor({
        model: this.deps.runModel ?? null,
        run: claimed.run,
        tkUrl: this.deps.tkUrl,
        token,
        work: claimed.work,
      }),
    );
    await this.claimAndLaunch();
  }

  private async launch(run: WorkRun, spec: RunSpec): Promise<void> {
    try {
      const { handle } = await this.deps.launcher.startRun(spec);
      this.deps.store.recordRunHandle(run.id, handle);
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      const detail = errorText(error);
      this.deps.onError(error);
      this.finishFailedRun(run, `run could not be started: ${detail}`, detail);
      this.announceEnded();
    }
  }
}

export { Dispatcher, ROUND_INTERVAL_MS };
export { EXITED_CONCERN, LONG_RUN_CONCERN, longRunNoteId } from "./dispatcher-follow.ts";
