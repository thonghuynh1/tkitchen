import type {
  ActOutcome,
  Plan,
  PlanActInput,
  PlanId,
  PlanLifecycle,
  PlanOpenInput,
  PlanSaveInput,
  PlanStepDraft,
  PlanStore,
  PlanStoreFaults,
  PlanView,
  SaveOutcome,
  StepActInput,
  StepRun,
} from "../contract.ts";
import { currentStepVersion, readLifecycle, readOpenPlan, readPlan } from "./plan-store-rows.ts";
import { ensureDatabaseDirectory, initSchema } from "./plan-store-schema.ts";
import { insertPlan, writeIncorporations, writeLifecycle, writeRevision } from "./plan-store-writes.ts";
import type { CardId } from "../../../cards/index.ts";
import { DatabaseSync } from "node:sqlite";
import { applyPlanAction } from "../plan-moves.ts";
import { applySave } from "../revisions.ts";
import { applyStepAction } from "../step-moves.ts";
import { nextActions } from "../next-actions.ts";

const BUSY_ERRCODE = 5;
const BUSY_TIMEOUT_MS = 5000;
const BUSY_WAIT_MS = 25;
const FIRST_ATTEMPT = 1;
const INT32_BYTES = 4;
const ONE_ROW = 1;
const TX_ATTEMPTS = 200;
const ZERO = 0;

function isBusyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && error.errcode === BUSY_ERRCODE;
}

function waitBriefly(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(INT32_BYTES)), ZERO, ZERO, ms);
}

function retryBusy<Value>(attemptOnce: () => Value): Value {
  for (let attempt = FIRST_ATTEMPT; attempt < TX_ATTEMPTS; attempt += FIRST_ATTEMPT) {
    try {
      return attemptOnce();
    } catch (error) {
      if (!isBusyError(error)) {
        throw error;
      }
      waitBriefly(BUSY_WAIT_MS);
    }
  }
  return attemptOnce();
}

function viewDefinitions(lifecycle: PlanLifecycle): readonly PlanStepDraft[] {
  if (lifecycle.plan.handedOverRev !== null) {
    return lifecycle.handedSteps;
  }
  const { revision } = lifecycle.plan;
  if (revision !== null) {
    return revision.steps;
  }
  return [];
}
function pendingRun(key: string): StepRun {
  return {
    key,
    notes: null,
    prUrl: null,
    releases: ZERO,
    reviewSession: null,
    session: null,
    status: "pending",
    verdicts: ZERO,
    version: ZERO,
  };
}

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
    const written = this.db
      .prepare(
        "UPDATE plan_step_run SET status = ?, session = ?, review_session = ?, pr_url = ?, notes = ?, releases = ?, verdicts = ?, version = ? WHERE plan_id = ? AND key = ? AND version = ?",
      )
      .run(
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
    return this.inRead(() => this.buildView(cardId));
  }

  private buildView(cardId: CardId): PlanView | null {
    const plan = readOpenPlan(this.db, cardId);
    if (plan === null) {
      return null;
    }
    const lifecycle = this.readLifecycle(plan);
    const defs = viewDefinitions(lifecycle);
    const steps = defs.map((def) => ({
      def,
      run: lifecycle.stepRuns.find((item) => item.key === def.key) ?? pendingRun(def.key),
    }));
    return {
      actions: nextActions(lifecycle),
      plan,
      questions: lifecycle.questions,
      revision: plan.revision,
      steps,
      validation: lifecycle.validations,
    };
  }

  public load(planId: PlanId): Plan | null {
    return readPlan(this.db, planId);
  }

  public openPlanFor(cardId: CardId): Plan | null {
    return readOpenPlan(this.db, cardId);
  }
}

export { SqlitePlanStore };
