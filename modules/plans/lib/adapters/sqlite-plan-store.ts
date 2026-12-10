import type {
  ActOutcome,
  ClaimWorkInput,
  ClaimWorkOutcome,
  EnqueueWorkInput,
  EnqueueWorkOutcome,
  FinishRunInput,
  Plan,
  PlanActInput,
  PlanId,
  PlanLifecycle,
  PlanOpenInput,
  PlanSaveInput,
  PlanStore,
  PlanStoreFaults,
  PlanView,
  RunAuthOutcome,
  RunId,
  RunTokenInput,
  SaveOutcome,
  StartRunInput,
  StepActInput,
  StoreSessionInput,
  StoredSessionFacts,
  WorkRequest,
  WorkRun,
} from "../contract.ts";
import {
  activeRuns,
  authenticateRunToken,
  claimNextWork,
  endedRunsToAnnounce,
  enqueueWork,
  failOrphanedRuns,
  finishRun,
  lastFinishedPlannerSession,
  listRuns,
  listWork,
  markTriggerEmitted,
  readRunSession,
  recordRunHandle,
  startRun,
  storeRunSession,
} from "./plan-work-store.ts";
import { buildPlanView, insertPlan, writeIncorporations, writeLifecycle, writeRevision } from "./plan-store-writes.ts";
import { currentStepVersion, prepareStatement, readLifecycle, readOpenPlan, readPlan } from "./plan-store-rows.ts";
import { ensureDatabaseDirectory, initSchema, retryBusy } from "./plan-store-schema.ts";
import type { CardId } from "../../../cards/index.ts";
import { DatabaseSync } from "node:sqlite";
import { applyPlanAction } from "../plan-moves.ts";
import { applySave } from "../revisions.ts";
import { applyStepAction } from "../step-moves.ts";

const BUSY_TIMEOUT_MS = 5000;
const ZERO_ROWS = 0;
const ONE_ROW = 1;

class SqlitePlanStore implements PlanStore {
  protected readonly db: DatabaseSync;
  private readonly faults: PlanStoreFaults | null;

  public constructor(dbPath: string, faults?: PlanStoreFaults) {
    ensureDatabaseDirectory(dbPath);
    this.faults = faults ?? null;
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA foreign_keys = ON");
      this.inTx(() => {
        initSchema(this.db);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  public close(): void {
    this.db.close();
  }

  private fault(point: "after-begin" | "before-commit" | "after-commit"): void {
    if (this.faults !== null) {
      this.faults.at(point);
    }
  }

  private inTx<Value>(work: () => Value): Value {
    return this.inTxWith("BEGIN IMMEDIATE", work);
  }

  private inRead<Value>(work: () => Value): Value {
    return this.inTxWith("BEGIN", work);
  }

  private inTxWith<Value>(begin: string, work: () => Value): Value {
    const value = retryBusy(() => this.runTx(begin, work));
    this.fault("after-commit");
    return value;
  }

  private runTx<Value>(begin: string, work: () => Value): Value {
    this.db.exec(begin);
    try {
      this.fault("after-begin");
      const value = work();
      this.fault("before-commit");
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
  }

  protected readLifecycle(plan: Plan): PlanLifecycle {
    return readLifecycle(this.db, plan);
  }

  private writeStepRun(next: PlanLifecycle, key: string, expectedVersion: number): boolean {
    const run = next.stepRuns.find((item) => item.key === key);
    if (!run) {
      throw new Error("step move produced no run");
    }
    const written = prepareStatement(
      this.db,
      "UPDATE plan_step_run SET status = ?, session = ?, review_session = ?, pr_url = ?, notes = ?, releases = ?, verdicts = ?, version = ? WHERE plan_id = ? AND key = ? AND version = ?",
    ).run(
      run.status,
      run.session,
      run.reviewSession,
      run.prUrl,
      run.notes,
      run.releases,
      run.verdicts,
      run.version,
      next.plan.id,
      run.key,
      expectedVersion,
    );
    return written.changes === ONE_ROW;
  }

  public act(input: PlanActInput): ActOutcome {
    return this.inTx(() => {
      const plan = readPlan(this.db, input.planId);
      if (plan === null) {
        return { kind: "refused", reason: "plan not found" };
      }
      const before = this.readLifecycle(plan);
      const outcome = applyPlanAction(before, { action: input.action, at: input.at, by: input.by });
      if (outcome.kind !== "done") {
        return outcome;
      }
      writeLifecycle(this.db, before, outcome.next);
      return { kind: "done", plan: outcome.next.plan };
    });
  }

  public stepAct(input: StepActInput): ActOutcome {
    return this.inTx(() => {
      const plan = readPlan(this.db, input.planId);
      if (plan === null) {
        return { kind: "refused", reason: "plan not found" };
      }
      const before = this.readLifecycle(plan);
      const outcome = applyStepAction(before, {
        action: input.action,
        by: input.by,
        expectedVersion: input.expectedVersion,
        key: input.key,
      });
      if (outcome.kind !== "done") {
        return outcome;
      }
      if (!this.writeStepRun(outcome.next, input.key, input.expectedVersion)) {
        return { kind: "stale", version: currentStepVersion(this.db, input.planId, input.key) };
      }
      return { kind: "done", plan: outcome.next.plan };
    });
  }

  public open(input: PlanOpenInput): "opened" | "refused" {
    if (input.by.kind === "router" || input.by.kind === "agent") {
      return "refused";
    }
    return this.inTx((): "opened" | "refused" => {
      if (readPlan(this.db, input.id) !== null) {
        return "refused";
      }
      if (this.openPlanFor(input.cardId) !== null) {
        return "refused";
      }
      insertPlan(this.db, input);
      return "opened";
    });
  }

  public save(input: PlanSaveInput): SaveOutcome {
    return this.inTx(() => {
      const plan = readPlan(this.db, input.planId);
      if (plan === null) {
        const refused: SaveOutcome = { kind: "refused", reason: "plan not found" };
        return refused;
      }
      const outcome = applySave(plan, input);
      if (outcome.kind !== "created") {
        return outcome;
      }
      return this.persistSave(input, outcome);
    });
  }

  private persistSave(
    input: PlanSaveInput,
    outcome: Extract<ReturnType<typeof applySave>, { kind: "created" }>,
  ): SaveOutcome {
    writeRevision(this.db, outcome.next, input);
    writeIncorporations(this.db, input, outcome.rev);
    return { kind: "created", rev: outcome.rev };
  }

  public view(cardId: CardId): PlanView | null {
    return this.inRead(() => buildPlanView(this.db, cardId, (plan) => this.readLifecycle(plan)));
  }
  public enqueueWork(input: EnqueueWorkInput): EnqueueWorkOutcome {
    return this.inTx(() => enqueueWork(this.db, input));
  }
  public claimNextWork(input: ClaimWorkInput): ClaimWorkOutcome {
    return this.inTx(() => claimNextWork(this.db, input));
  }
  public startRun(runId: RunId, input: StartRunInput): boolean {
    return this.inTx(() => startRun(this.db, runId, input));
  }
  public finishRun(input: FinishRunInput): boolean {
    return this.inTx(() => finishRun(this.db, input));
  }
  public storeRunSession(input: StoreSessionInput): boolean {
    return this.inTx(() => storeRunSession(this.db, input));
  }
  public readRunSession(runId: RunId): Uint8Array | null {
    return this.inRead(() => readRunSession(this.db, runId));
  }
  public lastFinishedPlannerSession(planId: PlanId): StoredSessionFacts | null {
    return this.inRead(() => lastFinishedPlannerSession(this.db, planId));
  }
  public failOrphanedRuns(at: string): readonly WorkRun[] {
    return this.inTx(() => failOrphanedRuns(this.db, at));
  }
  public authenticateRunToken(input: RunTokenInput): RunAuthOutcome {
    return this.inRead(() => authenticateRunToken(this.db, input));
  }
  public markTriggerEmitted(runId: RunId, at: string): boolean {
    return this.inTx(() => markTriggerEmitted(this.db, runId, at));
  }
  public listWork(planId: PlanId): readonly WorkRequest[] {
    return this.inRead(() => listWork(this.db, planId));
  }
  public listRuns(planId: PlanId): readonly WorkRun[] {
    return this.inRead(() => listRuns(this.db, planId));
  }
  public listActiveRuns(): readonly WorkRun[] {
    return this.inRead(() => activeRuns(this.db));
  }
  public listRunsToAnnounce(): readonly WorkRun[] {
    return this.inRead(() => endedRunsToAnnounce(this.db));
  }
  public recordRunHandle(runId: RunId, handle: string): boolean {
    return this.inTx(() => recordRunHandle(this.db, runId, handle));
  }

  public load(planId: PlanId): Plan | null {
    return readPlan(this.db, planId);
  }

  public loadState(planId: PlanId): PlanLifecycle | null {
    return this.inRead(() => {
      const plan = readPlan(this.db, planId);
      if (plan === null) {
        return null;
      }
      return this.readLifecycle(plan);
    });
  }

  public openPlanFor(cardId: CardId): Plan | null {
    return readOpenPlan(this.db, cardId);
  }

  public rowCounts(): { readonly plans: number; readonly work: number } {
    const planRow = prepareStatement(this.db, "SELECT COUNT(*) AS count FROM plan").get() ?? {};
    const workRow = prepareStatement(this.db, "SELECT COUNT(*) AS count FROM plan_work").get() ?? {};
    return { plans: Number(planRow["count"] ?? ZERO_ROWS), work: Number(workRow["count"] ?? ZERO_ROWS) };
  }
}

export { SqlitePlanStore };
