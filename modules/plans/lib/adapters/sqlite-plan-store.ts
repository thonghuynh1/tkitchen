import type {
  Actor,
  Plan,
  PlanDraft,
  PlanId,
  PlanOpenInput,
  PlanSaveInput,
  PlanStatus,
  PlanStore,
  PlanStoreFaults,
  SaveOutcome,
} from "../contract.ts";
import type { CardId } from "../../../cards/index.ts";
import { DatabaseSync } from "node:sqlite";
import { applySave } from "../revisions.ts";
import { isCardId } from "../../../cards/index.ts";
import { isPlanId } from "../contract.ts";
import { mkdirSync } from "node:fs";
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
  private readonly db: DatabaseSync;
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
    let lastError: unknown = null;
    for (let attempt = FIRST_ATTEMPT; attempt <= TX_ATTEMPTS; attempt += FIRST_ATTEMPT) {
      const outcome = this.tryTx(work);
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

  private tryTx<Value>(work: () => Value): { ok: true; value: Value } | { error: unknown; ok: false } {
    let began = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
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
        const created: SaveOutcome = { kind: "created", rev: outcome.rev };
        return created;
      }
      return outcome;
    });
  }

  public load(planId: PlanId): Plan | null {
    return this.readPlan(planId);
  }

  public openPlanFor(cardId: CardId): Plan | null {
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
