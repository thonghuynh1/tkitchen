import type { FindingAnswer, PlanFinding, PlanFindingLevel, PlanId, PlanValidation } from "../contract.ts";
import { intCol, nullableIntCol, nullableTextCol, prepareStatement, rowsOf, textCol } from "./plan-store-columns.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Row } from "./plan-store-columns.ts";

const ONE = 1;
const ZERO = 0;
const BLANK_BLOCKER_TEXT = "(no text recorded)";

function isFindingLevel(value: string): value is PlanFindingLevel {
  return value === "blocker" || value === "warning";
}

function validationKey(rev: number, session: string): string {
  return `${String(rev)}\0${session}`;
}

function findingFromRow(row: Row): PlanFinding {
  const level = textCol(row, "level");
  if (!isFindingLevel(level)) {
    throw new Error("stored plan finding is malformed");
  }
  return {
    addressedRev: nullableIntCol(row, "addressed_rev"),
    ignoredReason: nullableTextCol(row, "ignored_reason"),
    level,
    number: intCol(row, "number"),
    rev: intCol(row, "rev"),
    text: textCol(row, "text"),
  };
}

function readFindingsByValidation(db: DatabaseSync, planId: PlanId): ReadonlyMap<string, readonly PlanFinding[]> {
  const rows = rowsOf(
    prepareStatement(
      db,
      "SELECT rev, number, session, level, text, addressed_rev, ignored_reason FROM plan_finding WHERE plan_id = ? ORDER BY rev ASC, number ASC",
    ).all(planId),
  );
  const grouped = new Map<string, PlanFinding[]>();
  for (const row of rows) {
    const key = validationKey(intCol(row, "rev"), textCol(row, "session"));
    const list = grouped.get(key) ?? [];
    list.push(findingFromRow(row));
    grouped.set(key, list);
  }
  return grouped;
}

function maxFindingNumber(db: DatabaseSync, planId: PlanId, rev: number): number {
  const rows = rowsOf(
    prepareStatement(
      db,
      "SELECT coalesce(MAX(number), 0) AS max_number FROM plan_finding WHERE plan_id = ? AND rev = ?",
    ).all(planId, rev),
  );
  const [first] = rows;
  if (!first) {
    return ZERO;
  }
  return intCol(first, "max_number");
}

function writeValidationFindings(db: DatabaseSync, planId: PlanId, validation: PlanValidation): void {
  if (validation.findings.length === ZERO) {
    return;
  }
  let nextNumber = maxFindingNumber(db, planId, validation.rev);
  const insert = db.prepare(
    "INSERT INTO plan_finding (plan_id, rev, number, session, level, text, addressed_rev, ignored_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const finding of validation.findings) {
    nextNumber += ONE;
    insert.run(
      planId,
      validation.rev,
      nextNumber,
      validation.session,
      finding.level,
      finding.text,
      finding.addressedRev,
      finding.ignoredReason,
    );
  }
}

interface FindingAnswersWrite {
  readonly answers: readonly FindingAnswer[] | undefined;
  readonly planId: PlanId;
  readonly rev: number;
}

function writeFindingAnswers(db: DatabaseSync, input: FindingAnswersWrite): void {
  const { answers, planId, rev } = input;
  if (!answers || answers.length === ZERO) {
    return;
  }
  const markAddressed = db.prepare(
    "UPDATE plan_finding SET addressed_rev = ?, ignored_reason = NULL WHERE plan_id = ? AND rev = ? AND number = ?",
  );
  const markIgnored = db.prepare(
    "UPDATE plan_finding SET ignored_reason = ?, addressed_rev = NULL WHERE plan_id = ? AND rev = ? AND number = ?",
  );
  for (const answer of answers) {
    if ("addressed" in answer) {
      markAddressed.run(rev, planId, answer.rev, answer.number);
    } else {
      markIgnored.run(answer.ignoredReason, planId, answer.rev, answer.number);
    }
  }
}

function legacyFindingFor(
  verdict: string,
  concerns: string,
): { readonly level: PlanFindingLevel; readonly text: string } | null {
  const trimmed = concerns.trim();
  if (verdict === "not_ready") {
    if (trimmed === "") {
      return { level: "blocker", text: BLANK_BLOCKER_TEXT };
    }
    return { level: "blocker", text: concerns };
  }
  if (verdict === "ready" && trimmed !== "") {
    return { level: "warning", text: concerns };
  }
  return null;
}

function migrateLegacyRow(insert: ReturnType<DatabaseSync["prepare"]>, counters: Map<string, number>, row: Row): void {
  const finding = legacyFindingFor(textCol(row, "verdict"), textCol(row, "concerns"));
  if (finding === null) {
    return;
  }
  const planId = textCol(row, "plan_id");
  const rev = intCol(row, "rev");
  const key = `${planId}\0${String(rev)}`;
  const next = (counters.get(key) ?? ZERO) + ONE;
  counters.set(key, next);
  insert.run(planId, rev, next, textCol(row, "session"), finding.level, finding.text);
}

function migrateFindingsV2ToV3(db: DatabaseSync): void {
  const legacyRows = rowsOf(
    db
      .prepare(
        "SELECT plan_id, rev, session, verdict, concerns FROM plan_validation ORDER BY plan_id ASC, rev ASC, at ASC, session ASC",
      )
      .all(),
  );
  const insert = db.prepare(
    "INSERT INTO plan_finding (plan_id, rev, number, session, level, text, addressed_rev, ignored_reason) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
  );
  const counters = new Map<string, number>();
  for (const row of legacyRows) {
    migrateLegacyRow(insert, counters, row);
  }
}

function validationFromRow(
  row: Row,
  findingsByValidation: ReadonlyMap<string, readonly PlanFinding[]>,
): PlanValidation {
  const verdict = textCol(row, "verdict");
  if (verdict !== "ready" && verdict !== "not_ready") {
    throw new Error("stored plan validation is malformed");
  }
  const rev = intCol(row, "rev");
  const session = textCol(row, "session");
  return {
    at: textCol(row, "at"),
    findings: findingsByValidation.get(validationKey(rev, session)) ?? [],
    rev,
    session,
    verdict,
  };
}

function readValidations(db: DatabaseSync, planId: PlanId): PlanValidation[] {
  const validationRows = rowsOf(
    prepareStatement(
      db,
      "SELECT rev, session, verdict, at FROM plan_validation WHERE plan_id = ? ORDER BY rev ASC, at ASC, session ASC",
    ).all(planId),
  );
  const findingsByValidation = readFindingsByValidation(db, planId);
  return validationRows.map((row) => validationFromRow(row, findingsByValidation));
}

export { migrateFindingsV2ToV3, readValidations, writeFindingAnswers, writeValidationFindings };
