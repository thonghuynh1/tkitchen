import type { PlanLifecycle } from "../../modules/plans/index.ts";

type Sqlite = ReturnType<typeof process.getBuiltinModule<"node:sqlite">>;
type Reader = Pick<InstanceType<Sqlite["DatabaseSync"]>, "prepare">;
type Row = Readonly<Record<string, unknown>>;

function textOf(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== "string") {
    throw new TypeError(`bad text column ${name}`);
  }
  return value;
}

function nullableTextOf(row: Row, name: string): string | null {
  if (row[name] === null) {
    return null;
  }
  return textOf(row, name);
}

function intOf(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== "number") {
    throw new TypeError(`bad int column ${name}`);
  }
  return value;
}

function nullableIntOf(row: Row, name: string): number | null {
  if (row[name] === null) {
    return null;
  }
  return intOf(row, name);
}

function stringsOf(row: Row, name: string): readonly string[] {
  const value: unknown = JSON.parse(textOf(row, name));
  if (Array.isArray(value) && value.every((item: unknown) => typeof item === "string")) {
    return value;
  }
  throw new TypeError(`bad string array column ${name}`);
}

function badEnum(name: string): never {
  throw new TypeError(`bad enum column ${name}`);
}

function enumOf<Value extends string>(row: Row, name: string, values: readonly Value[]): Value {
  const value = textOf(row, name);
  const found = values.find((option) => option === value);
  return found ?? badEnum(name);
}

function handedSteps(db: Reader, id: PlanLifecycle["plan"]["id"], rev: number | null): PlanLifecycle["handedSteps"] {
  if (rev === null) {
    return [];
  }
  return db
    .prepare(
      "SELECT key, title, repo, depends_on, substeps FROM plan_step WHERE plan_id = ? AND rev = ? ORDER BY position",
    )
    .all(id, rev)
    .map((row: Row) => ({
      dependsOn: stringsOf(row, "depends_on"),
      key: textOf(row, "key"),
      repo: nullableTextOf(row, "repo"),
      substeps: stringsOf(row, "substeps"),
      title: textOf(row, "title"),
    }));
}

const DECISIONS = ["approve", "reject", "force_submit", "hand_over", "skip", "close", "decide_escalation"] as const;
function decisions(db: Reader, id: PlanLifecycle["plan"]["id"]): PlanLifecycle["decisions"] {
  return db
    .prepare("SELECT seq, kind, rev, by, reason, at FROM plan_decision WHERE plan_id = ? ORDER BY seq")
    .all(id)
    .map((row: Row) => ({
      at: textOf(row, "at"),
      by: textOf(row, "by"),
      kind: enumOf(row, "kind", DECISIONS),
      reason: nullableTextOf(row, "reason"),
      rev: nullableIntOf(row, "rev"),
      seq: intOf(row, "seq"),
    }));
}

function questions(db: Reader, id: PlanLifecycle["plan"]["id"]): PlanLifecycle["questions"] {
  return db
    .prepare(
      "SELECT number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in FROM plan_question WHERE plan_id = ? ORDER BY number",
    )
    .all(id)
    .map((row: Row) => ({
      answer: nullableTextOf(row, "answer"),
      answeredAt: nullableTextOf(row, "answered_at"),
      answeredBy: nullableTextOf(row, "answered_by"),
      assumption: nullableTextOf(row, "assumption"),
      incorporatedIn: nullableIntOf(row, "incorporated_in"),
      number: intOf(row, "number"),
      options: stringsOf(row, "options"),
      recommended: nullableTextOf(row, "recommended"),
      text: textOf(row, "text"),
    }));
}

const STATUSES = [
  "pending",
  "in_progress",
  "ready_for_review",
  "in_review",
  "changes_requested",
  "awaiting_merge",
  "done",
  "failed",
] as const;
function stepRuns(db: Reader, id: PlanLifecycle["plan"]["id"]): PlanLifecycle["stepRuns"] {
  return db
    .prepare(
      "SELECT key, status, session, review_session, pr_url, notes, releases, verdicts, version FROM plan_step_run WHERE plan_id = ? ORDER BY key",
    )
    .all(id)
    .map((row: Row) => ({
      key: textOf(row, "key"),
      notes: nullableTextOf(row, "notes"),
      prUrl: nullableTextOf(row, "pr_url"),
      releases: intOf(row, "releases"),
      reviewSession: nullableTextOf(row, "review_session"),
      session: nullableTextOf(row, "session"),
      status: enumOf(row, "status", STATUSES),
      verdicts: intOf(row, "verdicts"),
      version: intOf(row, "version"),
    }));
}

function findingsByValidation(
  db: Reader,
  id: PlanLifecycle["plan"]["id"],
): ReadonlyMap<string, PlanLifecycle["validations"][number]["findings"]> {
  const grouped = new Map<string, PlanLifecycle["validations"][number]["findings"][number][]>();
  const rows = db
    .prepare(
      "SELECT rev, number, session, level, text, addressed_rev, ignored_reason FROM plan_finding WHERE plan_id = ? ORDER BY rev ASC, number ASC",
    )
    .all(id);
  for (const row of rows) {
    const rev = intOf(row, "rev");
    const session = textOf(row, "session");
    const key = `${String(rev)}\0${session}`;
    const list = grouped.get(key) ?? [];
    list.push({
      addressedRev: nullableIntOf(row, "addressed_rev"),
      ignoredReason: nullableTextOf(row, "ignored_reason"),
      level: enumOf(row, "level", ["blocker", "warning"]),
      number: intOf(row, "number"),
      rev,
      text: textOf(row, "text"),
    });
    grouped.set(key, list);
  }
  return grouped;
}

function validations(db: Reader, id: PlanLifecycle["plan"]["id"]): PlanLifecycle["validations"] {
  const byValidation = findingsByValidation(db, id);
  return db
    .prepare("SELECT rev, session, verdict, at FROM plan_validation WHERE plan_id = ? ORDER BY rev, session")
    .all(id)
    .map((row: Row) => {
      const rev = intOf(row, "rev");
      const session = textOf(row, "session");
      return {
        at: textOf(row, "at"),
        findings: byValidation.get(`${String(rev)}\0${session}`) ?? [],
        rev,
        session,
        verdict: enumOf(row, "verdict", ["ready", "not_ready"]),
      };
    });
}

function traceWriter(db: Reader, plan: PlanLifecycle["plan"]["id"], rev: number): string | null {
  const row = db
    .prepare("SELECT written_by_session FROM plan_revision WHERE plan_id = ? AND number = ?")
    .get(plan, rev);
  if (!row) {
    return null;
  }
  return nullableTextOf(row, "written_by_session");
}

export type { Reader };
export { decisions, handedSteps, questions, stepRuns, traceWriter, validations };
