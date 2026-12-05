import type {
  ActOutcome,
  Actor,
  Plan,
  PlanActInput,
  PlanDraft,
  PlanId,
  PlanLifecycle,
  PlanOpenInput,
  PlanQuestion,
  PlanSaveInput,
  PlanStatus,
  PlanStore,
  PlanStoreFaults,
  PlanValidation,
  PlanView,
  SaveOutcome,
  StepActInput,
  StepRun,
  StepStatus,
} from "../contract.ts";
import type { CardId } from "../../../cards/index.ts";
import { DatabaseSync } from "node:sqlite";
import { applyPlanAction } from "../plan-moves.ts";
import { applySave } from "../revisions.ts";
import { applyStepAction } from "../step-moves.ts";
import { incorporateQuestions } from "../questions.ts";
import { isCardId } from "../../../cards/index.ts";
import { isPlanId } from "../contract.ts";
import { mkdirSync } from "node:fs";
import { nextActions } from "../next-actions.ts";
import path from "node:path";

const BUSY_ERRCODE = 5;
const BUSY_TIMEOUT_MS = 5000;
const BUSY_WAIT_MS = 25;
const FIRST_ATTEMPT = 1;
const INT32_BYTES = 4;
const PLAN_SCHEMA_VERSION = 1;
const TX_ATTEMPTS = 200;
const ZERO = 0;

const DDL = [
  "CREATE TABLE IF NOT EXISTS plan_schema (version INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, repo TEXT, status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','approved','skipped','closed')), current_rev INTEGER NOT NULL DEFAULT 0, current_hash TEXT, approved_rev INTEGER, handed_over_rev INTEGER, skip_reason TEXT, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, ended_at TEXT, CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)))",
  "CREATE UNIQUE INDEX IF NOT EXISTS plan_one_open_per_card ON plan(card_id) WHERE status NOT IN ('closed','skipped')",
  "CREATE TABLE IF NOT EXISTS plan_revision (plan_id TEXT NOT NULL REFERENCES plan(id), number INTEGER NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL, written_by_session TEXT, written_by TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE IF NOT EXISTS plan_step (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, repo TEXT, depends_on TEXT NOT NULL, substeps TEXT NOT NULL, PRIMARY KEY (plan_id, rev, key))",
  "CREATE TABLE IF NOT EXISTS plan_step_run (plan_id TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','in_progress','ready_for_review','in_review','changes_requested','awaiting_merge','done','failed')), session TEXT, review_session TEXT, pr_url TEXT, notes TEXT, releases INTEGER NOT NULL DEFAULT 0, verdicts INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (plan_id, key))",
  "CREATE TABLE IF NOT EXISTS plan_question (plan_id TEXT NOT NULL, number INTEGER NOT NULL, text TEXT NOT NULL, options TEXT NOT NULL, recommended TEXT, assumption TEXT, answer TEXT, answered_by TEXT, answered_at TEXT, incorporated_in INTEGER, PRIMARY KEY (plan_id, number))",
  "CREATE TABLE IF NOT EXISTS plan_validation (plan_id TEXT NOT NULL, rev INTEGER NOT NULL, session TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('ready','not_ready')), concerns TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (plan_id, rev, session))",
  "CREATE TABLE IF NOT EXISTS plan_decision (plan_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('approve','reject','force_submit','hand_over','skip','close','decide_escalation')), rev INTEGER, by TEXT NOT NULL, reason TEXT, at TEXT NOT NULL, PRIMARY KEY (plan_id, seq))",
  "CREATE TABLE IF NOT EXISTS plan_work (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, role TEXT NOT NULL, step_key TEXT, rev INTEGER NOT NULL, executor TEXT, resume_from TEXT, brief TEXT, requested_by TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL)",
  "CREATE UNIQUE INDEX IF NOT EXISTS plan_work_one_open ON plan_work (plan_id, role, coalesce(step_key, ''), rev) WHERE status IN ('requested','starting','running')",
];

const PLAN_COLUMNS =
  "id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at";

type Row = Readonly<Record<string, unknown>>;

function isBusyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && error.errcode === BUSY_ERRCODE;
}

function waitBriefly(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(INT32_BYTES)), ZERO, ZERO, ms);
}

function rowsOf(value: unknown): Row[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Row => typeof item === "object" && item !== null);
  }
  return [];
}

function firstRow(value: unknown): Row | null {
  const rows = rowsOf(value);
  if (rows.length === ZERO) {
    return null;
  }
  return rows[ZERO] ?? null;
}

function textCol(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== "string") {
    throw new TypeError(`column ${name} is not text`);
  }
  return value;
}

function nullableTextCol(row: Row, name: string): string | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`column ${name} is not text or null`);
  }
  return value;
}

function intCol(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== "number") {
    throw new TypeError(`column ${name} is not a number`);
  }
  return value;
}

function nullableIntCol(row: Row, name: string): number | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "number") {
    throw new TypeError(`column ${name} is not a number or null`);
  }
  return value;
}

function isStepStatus(value: string): value is StepStatus {
  return (
    value === "pending" ||
    value === "in_progress" ||
    value === "ready_for_review" ||
    value === "in_review" ||
    value === "changes_requested" ||
    value === "awaiting_merge" ||
    value === "done" ||
    value === "failed"
  );
}

function isPlanStatus(value: string): value is PlanStatus {
  return (
    value === "draft" ||
    value === "pending_approval" ||
    value === "approved" ||
    value === "skipped" ||
    value === "closed"
  );
}

function actorText(by: Actor): string {
  if (by.kind === "owner") {
    return by.id;
  }
  if (by.kind === "router") {
    return "router";
  }
  return by.sessionId;
}

function actorSession(by: Actor): string | null {
  if (by.kind === "judge" || by.kind === "agent") {
    return by.sessionId;
  }
  return null;
}

function parseTextList(raw: string, name: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new TypeError(`stored ${name} is malformed`);
  }
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") {
      throw new TypeError(`stored ${name} is malformed`);
    }
    out.push(item);
  }
  return out;
}

export class SqlitePlanStore implements PlanStore {
  protected readonly db: DatabaseSync;
  private readonly faults: PlanStoreFaults | null;

  public constructor(dbPath: string, faults?: PlanStoreFaults) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.faults = faults ?? null;
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
    this.inTx(() => {
      this.initSchema();
    });
  }

  private initSchema(): void {
    for (const stmt of DDL) {
      this.db.exec(stmt);
    }
    this.db
      .prepare("INSERT INTO plan_schema (version) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM plan_schema)")
      .run(PLAN_SCHEMA_VERSION);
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
    let lastError: unknown = null;
    for (let attempt = FIRST_ATTEMPT; attempt <= TX_ATTEMPTS; attempt += FIRST_ATTEMPT) {
      const outcome = this.tryTx(begin, work);
      if (outcome.ok) {
        return outcome.value;
      }
      lastError = outcome.error;
      if (!isBusyError(outcome.error)) {
        throw outcome.error;
      }
      waitBriefly(BUSY_WAIT_MS);
    }
    throw lastError;
  }

  private tryTx<Value>(begin: string, work: () => Value): { ok: true; value: Value } | { error: unknown; ok: false } {
    let began = false;
    try {
      this.db.exec(begin);
      began = true;
      this.fault("after-begin");
      const value = work();
      this.fault("before-commit");
      this.db.exec("COMMIT");
      this.fault("after-commit");
      return { ok: true, value };
    } catch (error) {
      if (began && this.db.isTransaction) {
        this.db.exec("ROLLBACK");
      }
      return { error, ok: false };
    }
  }

  private planFromRow(row: Row): Plan {
    const rawPlanId = textCol(row, "id");
    const rawCardId = textCol(row, "card_id");
    const status = textCol(row, "status");
    if (!isPlanId(rawPlanId) || !isCardId(rawCardId) || !isPlanStatus(status)) {
      throw new Error("stored plan row is malformed");
    }
    const currentRev = intCol(row, "current_rev");
    let revision: PlanDraft | null = null;
    if (currentRev > ZERO) {
      revision = this.readRevision(rawPlanId, currentRev);
    }
    return {
      approvedRev: nullableIntCol(row, "approved_rev"),
      cardId: rawCardId,
      currentHash: nullableTextCol(row, "current_hash"),
      currentRev,
      endedAt: nullableTextCol(row, "ended_at"),
      handedOverRev: nullableIntCol(row, "handed_over_rev"),
      id: rawPlanId,
      openedAt: textCol(row, "opened_at"),
      openedBy: textCol(row, "opened_by"),
      repo: nullableTextCol(row, "repo"),
      revision,
      skipReason: nullableTextCol(row, "skip_reason"),
      status,
    };
  }

  private readRevision(planId: PlanId, rev: number): PlanDraft {
    const row = firstRow(
      this.db.prepare("SELECT body FROM plan_revision WHERE plan_id = ? AND number = ?").all(planId, rev),
    );
    if (row === null) {
      throw new Error("stored plan revision is missing");
    }
    const stepRows = rowsOf(
      this.db
        .prepare(
          "SELECT key, title, repo, depends_on, substeps FROM plan_step WHERE plan_id = ? AND rev = ? ORDER BY position ASC",
        )
        .all(planId, rev),
    );
    return {
      body: textCol(row, "body"),
      steps: stepRows.map((stepRow) => ({
        dependsOn: parseTextList(textCol(stepRow, "depends_on"), "depends_on"),
        key: textCol(stepRow, "key"),
        repo: nullableTextCol(stepRow, "repo"),
        substeps: parseTextList(textCol(stepRow, "substeps"), "substeps"),
        title: textCol(stepRow, "title"),
      })),
    };
  }

  private readPlan(planId: PlanId): Plan | null {
    const row = firstRow(this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM plan WHERE id = ?`).all(planId));
    if (row === null) {
      return null;
    }
    return this.planFromRow(row);
  }

  private writeRevision(next: Plan, input: PlanSaveInput): void {
    const { revision } = next;
    if (revision === null) {
      throw new Error("created save has no revision");
    }
    this.db
      .prepare("UPDATE plan SET status = ?, current_rev = ?, current_hash = ? WHERE id = ?")
      .run(next.status, next.currentRev, next.currentHash, next.id);
    this.db
      .prepare(
        "INSERT INTO plan_revision (plan_id, number, body, hash, written_by_session, written_by, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        next.id,
        next.currentRev,
        revision.body,
        next.currentHash,
        actorSession(input.by),
        actorText(input.by),
        input.at,
      );
    const insertStep = this.db.prepare(
      "INSERT INTO plan_step (plan_id, rev, key, position, title, repo, depends_on, substeps) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const [position, step] of revision.steps.entries()) {
      insertStep.run(
        next.id,
        next.currentRev,
        step.key,
        position,
        step.title,
        step.repo,
        JSON.stringify(step.dependsOn),
        JSON.stringify(step.substeps),
      );
    }
    const insertRun = this.db.prepare(
      "INSERT OR IGNORE INTO plan_step_run (plan_id, key, status, releases, verdicts, version) VALUES (?, ?, 'pending', 0, 0, 0)",
    );
    for (const step of revision.steps) {
      insertRun.run(next.id, step.key);
    }
  }

  private writeIncorporations(planId: PlanId, numbers: readonly number[], rev: number): void {
    const updated = incorporateQuestions(this.readQuestions(planId), numbers, rev);
    const update = this.db.prepare("UPDATE plan_question SET incorporated_in = ? WHERE plan_id = ? AND number = ?");
    for (const question of updated) {
      update.run(question.incorporatedIn, planId, question.number);
    }
  }

  private readQuestions(planId: PlanId): PlanQuestion[] {
    const rows = rowsOf(
      this.db
        .prepare(
          "SELECT number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in FROM plan_question WHERE plan_id = ? ORDER BY number ASC",
        )
        .all(planId),
    );
    return rows.map((row) => ({
      answer: nullableTextCol(row, "answer"),
      answeredAt: nullableTextCol(row, "answered_at"),
      answeredBy: nullableTextCol(row, "answered_by"),
      assumption: nullableTextCol(row, "assumption"),
      incorporatedIn: nullableIntCol(row, "incorporated_in"),
      number: intCol(row, "number"),
      options: parseTextList(textCol(row, "options"), "options"),
      recommended: nullableTextCol(row, "recommended"),
      text: textCol(row, "text"),
    }));
  }

  protected readLifecycle(plan: Plan): PlanLifecycle {
    const validationRows = rowsOf(
      this.db
        .prepare(
          "SELECT rev, session, verdict, concerns, at FROM plan_validation WHERE plan_id = ? ORDER BY rev ASC, at ASC, session ASC",
        )
        .all(plan.id),
    );
    const validations: PlanValidation[] = validationRows.map((row) => {
      const verdict = textCol(row, "verdict");
      if (verdict !== "ready" && verdict !== "not_ready") {
        throw new Error("stored plan validation is malformed");
      }
      return {
        at: textCol(row, "at"),
        concerns: textCol(row, "concerns"),
        rev: intCol(row, "rev"),
        session: textCol(row, "session"),
        verdict,
      };
    });
    const decisionRows = rowsOf(
      this.db
        .prepare("SELECT seq, kind, rev, by, reason, at FROM plan_decision WHERE plan_id = ? ORDER BY seq ASC")
        .all(plan.id),
    );
    const runRows = rowsOf(
      this.db
        .prepare(
          "SELECT key, status, session, review_session, pr_url, notes, releases, verdicts, version FROM plan_step_run WHERE plan_id = ? ORDER BY key ASC",
        )
        .all(plan.id),
    );
    const stepRuns: StepRun[] = runRows.map((row) => {
      const status = textCol(row, "status");
      if (!isStepStatus(status)) {
        throw new Error("stored plan step run is malformed");
      }
      return {
        key: textCol(row, "key"),
        notes: nullableTextCol(row, "notes"),
        prUrl: nullableTextCol(row, "pr_url"),
        releases: intCol(row, "releases"),
        reviewSession: nullableTextCol(row, "review_session"),
        session: nullableTextCol(row, "session"),
        status,
        verdicts: intCol(row, "verdicts"),
        version: intCol(row, "version"),
      };
    });
    let currentWrittenBySession: string | null = null;
    if (plan.currentRev > ZERO) {
      const row = firstRow(
        this.db
          .prepare("SELECT written_by_session FROM plan_revision WHERE plan_id = ? AND number = ?")
          .all(plan.id, plan.currentRev),
      );
      if (row === null) {
        throw new Error("stored plan revision is missing");
      }
      currentWrittenBySession = nullableTextCol(row, "written_by_session");
    }
    return {
      currentWrittenBySession,
      decisions: decisionRows.map((row) => {
        const kind = textCol(row, "kind");
        if (
          kind !== "approve" &&
          kind !== "reject" &&
          kind !== "force_submit" &&
          kind !== "hand_over" &&
          kind !== "skip" &&
          kind !== "close" &&
          kind !== "decide_escalation"
        ) {
          throw new Error("stored plan decision is malformed");
        }
        return {
          at: textCol(row, "at"),
          by: textCol(row, "by"),
          kind,
          reason: nullableTextCol(row, "reason"),
          rev: nullableIntCol(row, "rev"),
          seq: intCol(row, "seq"),
        };
      }),
      handedSteps: plan.handedOverRev === null ? [] : this.readRevision(plan.id, plan.handedOverRev).steps,
      plan,
      questions: this.readQuestions(plan.id),
      stepRuns,
      validations,
    };
  }

  private writeLifecycle(before: PlanLifecycle, next: PlanLifecycle): void {
    const { plan } = next;
    this.db
      .prepare(
        "UPDATE plan SET status = ?, approved_rev = ?, handed_over_rev = ?, skip_reason = ?, ended_at = ? WHERE id = ?",
      )
      .run(plan.status, plan.approvedRev, plan.handedOverRev, plan.skipReason, plan.endedAt, plan.id);
    const upsertQuestion = this.db.prepare(
      "INSERT INTO plan_question (plan_id, number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(plan_id, number) DO UPDATE SET answer = excluded.answer, answered_by = excluded.answered_by, answered_at = excluded.answered_at, incorporated_in = excluded.incorporated_in",
    );
    for (const question of next.questions) {
      upsertQuestion.run(
        plan.id,
        question.number,
        question.text,
        JSON.stringify(question.options),
        question.recommended,
        question.assumption,
        question.answer,
        question.answeredBy,
        question.answeredAt,
        question.incorporatedIn,
      );
    }
    const insertValidation = this.db.prepare(
      "INSERT OR IGNORE INTO plan_validation (plan_id, rev, session, verdict, concerns, at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const validation of next.validations) {
      insertValidation.run(
        plan.id,
        validation.rev,
        validation.session,
        validation.verdict,
        validation.concerns,
        validation.at,
      );
    }
    const insertDecision = this.db.prepare(
      "INSERT INTO plan_decision (plan_id, seq, kind, rev, by, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const decision of next.decisions.slice(before.decisions.length)) {
      insertDecision.run(plan.id, decision.seq, decision.kind, decision.rev, decision.by, decision.reason, decision.at);
    }
  }

  private writeStepRun(next: PlanLifecycle, key: string): void {
    const run = next.stepRuns.find((item) => item.key === key);
    if (run === undefined) {
      throw new Error("step move produced no run");
    }
    this.db
      .prepare(
        "UPDATE plan_step_run SET status = ?, session = ?, review_session = ?, pr_url = ?, notes = ?, releases = ?, verdicts = ?, version = ? WHERE plan_id = ? AND key = ?",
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
      );
  }

  public act(input: PlanActInput): ActOutcome {
    return this.inTx(() => {
      const plan = this.readPlan(input.planId);
      if (plan === null) {
        return { kind: "refused", reason: "plan not found" };
      }
      const before = this.readLifecycle(plan);
      const outcome = applyPlanAction(before, { action: input.action, at: input.at, by: input.by });
      if (outcome.kind !== "done") {
        return outcome;
      }
      this.writeLifecycle(before, outcome.next);
      return { kind: "done", plan: outcome.next.plan };
    });
  }

  public stepAct(input: StepActInput): ActOutcome {
    return this.inTx(() => {
      const plan = this.readPlan(input.planId);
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
      this.writeStepRun(outcome.next, input.key);
      return { kind: "done", plan: outcome.next.plan };
    });
  }

  public open(input: PlanOpenInput): "opened" | "refused" {
    if (input.by.kind === "router" || input.by.kind === "agent") {
      return "refused";
    }
    return this.inTx(() => {
      if (this.readPlan(input.id) !== null) {
        return "refused" as const;
      }
      if (this.openPlanFor(input.cardId) !== null) {
        return "refused" as const;
      }
      this.db
        .prepare(
          "INSERT INTO plan (id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at) VALUES (?, ?, ?, 'draft', 0, NULL, NULL, NULL, NULL, ?, ?, NULL)",
        )
        .run(input.id, input.cardId, input.repo, actorText(input.by), input.at);
      return "opened" as const;
    });
  }

  public save(input: PlanSaveInput): SaveOutcome {
    return this.inTx(() => {
      const plan = this.readPlan(input.planId);
      if (plan === null) {
        const refused: SaveOutcome = { kind: "refused", reason: "plan not found" };
        return refused;
      }
      const outcome = applySave(plan, input);
      if (outcome.kind === "created") {
        this.writeRevision(outcome.next, input);
        this.writeIncorporations(input.planId, input.incorporates, outcome.rev);
        const created: SaveOutcome = { kind: "created", rev: outcome.rev };
        return created;
      }
      return outcome;
    });
  }

  public view(cardId: CardId): PlanView | null {
    return this.inRead(() => this.buildView(cardId));
  }

  private buildView(cardId: CardId): PlanView | null {
    const plan = this.readOpenPlan(cardId);
    if (plan === null) {
      return null;
    }
    const lifecycle = this.readLifecycle(plan);
    let defs = lifecycle.handedSteps;
    if (plan.handedOverRev === null) {
      defs = [];
      if (plan.revision !== null) {
        defs = plan.revision.steps;
      }
    }
    const steps = defs.map((def) => {
      const run = lifecycle.stepRuns.find((item) => item.key === def.key) ?? {
        key: def.key,
        notes: null,
        prUrl: null,
        releases: 0,
        reviewSession: null,
        session: null,
        status: "pending" as const,
        verdicts: 0,
        version: 0,
      };
      return { def, run };
    });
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
    return this.readPlan(planId);
  }

  public openPlanFor(cardId: CardId): Plan | null {
    return this.readOpenPlan(cardId);
  }

  private readOpenPlan(cardId: CardId): Plan | null {
    const row = firstRow(
      this.db
        .prepare(`SELECT ${PLAN_COLUMNS} FROM plan WHERE card_id = ? AND status NOT IN ('closed','skipped') LIMIT 1`)
        .all(cardId),
    );
    if (row === null) {
      return null;
    }
    return this.planFromRow(row);
  }
}
