import { AT, CARD, NONE, ONE, PLAN, runOf, workOf } from "./ids.ts";
import type { DispatcherDeps, DispatcherNote, RunFinishedFacts, RunMint } from "../index.ts";
import type { CardId } from "../../cards/index.ts";
import { Dispatcher } from "../index.ts";
import type { DispatcherTrigger } from "../../triggers/index.ts";
import { FakeLauncher } from "./fake-launcher.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import type { PlanId } from "../../plans/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { TimerScheduler } from "./timer-scheduler.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { runFinishedTrigger } from "../../triggers/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const { mkdtemp, rm } = process.getBuiltinModule("node:fs/promises");
const { tmpdir } = process.getBuiltinModule("node:os");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

const OWNER_GITHUB_ID = 1;
const PAD = 4;
const RETRIES = 3;

interface EnqueueOptions {
  readonly role?: "implementer" | "reviewer";
}

function mintOf(): RunMint {
  const counter = { value: NONE };
  return () => {
    counter.value += ONE;
    const serial = String(counter.value).padStart(PAD, "0");
    return { runId: runOf(`runsimulation${serial}`), token: `token-${serial}` };
  };
}

class DispatcherWorld {
  public readonly dbPath: string;
  public readonly store: SqlitePlanStore;
  private readonly dir: string;
  private readonly dispatcher: Dispatcher;
  private readonly launcher = new FakeLauncher();
  private readonly scheduler = new TimerScheduler();
  private readonly kitchen: KitchenStore;
  private readonly callLog: string[] = [];
  private readonly errorLog: unknown[] = [];
  private readonly noteLog: DispatcherNote[] = [];
  private announceFailure: string | null = null;
  private nowMs = Date.parse(AT);
  private wakeCount = NONE;

  public constructor(dir: string, maxRuns: number) {
    this.dir = dir;
    this.dbPath = `${dir}/kitchen.db`;
    this.store = new SqlitePlanStore(this.dbPath);
    this.kitchen = new KitchenStore(this.dbPath);
    this.store.open({
      at: AT,
      by: { id: userIdFromGithub(OWNER_GITHUB_ID), kind: "owner" },
      cardId: CARD,
      id: PLAN,
      repo: null,
    });
    this.dispatcher = new Dispatcher(this.deps(maxRuns));
  }

  private deps(maxRuns: number): DispatcherDeps {
    return {
      announcer: {
        announce: (facts: RunFinishedFacts) => {
          this.announce(facts);
        },
      },
      clock: { now: () => new Date(this.nowMs) },
      launcher: this.launcher,
      machine: "test-machine",
      maxRuns,
      mint: mintOf(),
      notes: {
        post: (note) => {
          this.noteLog.push(note);
        },
      },
      onError: (error) => {
        this.errorLog.push(error);
      },
      onTrigger: () => {
        this.wakeCount += ONE;
        this.callLog.push("wake");
      },
      scheduler: this.scheduler,
      store: this.store,
      tkUrl: "http://127.0.0.1:1",
    };
  }

  private announce(facts: RunFinishedFacts): void {
    if (this.announceFailure !== null) {
      throw new Error(this.announceFailure);
    }
    this.callLog.push("announce");
    this.kitchen.insertEvent(runFinishedTrigger(facts));
  }

  public async close(): Promise<void> {
    this.store.close();
    this.kitchen.close();
    await rm(this.dir, { force: true, maxRetries: RETRIES, recursive: true });
  }

  public nowIso(): string {
    return new Date(this.nowMs).toISOString();
  }

  public advanceMs(ms: number): void {
    this.nowMs += ms;
  }

  public openCardPlan(rawCard: string, rawPlan: string): { readonly cardId: CardId; readonly planId: PlanId } {
    if (!isCardId(rawCard) || !isPlanId(rawPlan)) {
      throw new Error("bad test ids");
    }
    this.store.open({
      at: this.nowIso(),
      by: { id: userIdFromGithub(OWNER_GITHUB_ID), kind: "owner" },
      cardId: rawCard,
      id: rawPlan,
      repo: null,
    });
    return { cardId: rawCard, planId: rawPlan };
  }

  public enqueue(name: string, options: EnqueueOptions & { readonly planId?: PlanId } = {}): void {
    this.store.enqueueWork({
      at: this.nowIso(),
      brief: "do it",
      executor: null,
      id: workOf(`work-${name}-0001`),
      planId: options.planId ?? PLAN,
      requestedBy: "judge-session-1",
      resumeFrom: null,
      rev: ONE,
      role: options.role ?? "implementer",
      stepKey: name,
    });
  }

  public holdStep(key: string, session: string): void {
    const db = new DatabaseSync(this.dbPath);
    try {
      db.prepare(
        "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes) VALUES (?, ?, 'in_progress', ?, NULL, NULL, NULL)",
      ).run(PLAN, key, session);
    } finally {
      db.close();
    }
  }

  public holders(): number {
    const db = new DatabaseSync(this.dbPath, { readOnly: true });
    try {
      return db.prepare("SELECT session FROM plan_step_run WHERE session IS NOT NULL").all().length;
    } finally {
      db.close();
    }
  }

  public failAnnouncements(text: string | null): void {
    this.announceFailure = text;
  }

  public async start(): Promise<void> {
    await this.dispatcher.start();
  }

  public async stop(): Promise<void> {
    await this.dispatcher.stop();
  }

  public async wake(): Promise<void> {
    await this.dispatcher.wake();
  }

  public async round(): Promise<void> {
    await this.dispatcher.round();
  }

  public async overlappingRounds(): Promise<void> {
    await Promise.all([this.dispatcher.round(), this.dispatcher.round()]);
  }

  public kill(handle: string, detail?: { readonly errorText: string | null; readonly exitCode: number | null }): void {
    this.launcher.kill(handle, detail);
  }

  public reportRunningError(handle: string, errorText: string): void {
    this.launcher.reportRunningError(handle, errorText);
  }

  public stoppedHandles(): readonly string[] {
    return this.launcher.stoppedHandles();
  }

  public notes(): readonly DispatcherNote[] {
    return [...this.noteLog];
  }

  public failStartsWith(text: string | null): void {
    this.launcher.failStartsWith(text);
  }

  public crashStarts(): void {
    this.launcher.crashStarts();
  }

  public breakChecks(): void {
    this.launcher.breakChecks();
  }

  public crashChecks(): void {
    this.launcher.crashChecks();
  }

  public fireTimer(): void {
    this.scheduler.fire();
  }

  public sleepers(): number {
    return this.scheduler.sleepers();
  }

  public calls(): readonly string[] {
    return [...this.callLog];
  }

  public errors(): readonly unknown[] {
    return [...this.errorLog];
  }

  public wakes(): number {
    return this.wakeCount;
  }

  public announcedTriggers(): readonly DispatcherTrigger[] {
    return this.kitchen.listTriggers({ source: "dispatcher" });
  }

  public announcedRunIds(): readonly string[] {
    const ids: string[] = [];
    for (const trigger of this.announcedTriggers()) {
      ids.push(trigger.meta.runId);
    }
    return ids;
  }

  public activeCount(): number {
    return this.store.listActiveRuns().length;
  }

  public launched(): readonly string[] {
    return this.launcher.started().map((spec) => spec.workId);
  }
}

async function openWorld(maxRuns: number): Promise<DispatcherWorld> {
  const dir = await mkdtemp(`${tmpdir()}/tkitchen-dispatcher-`);
  return new DispatcherWorld(dir, maxRuns);
}

type World = Readonly<DispatcherWorld>;

export { DispatcherWorld, openWorld };
export type { World };
