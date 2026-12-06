import type {
  Actor,
  Plan,
  PlanDecision,
  PlanId,
  PlanLifecycle,
  PlanOpenInput,
  PlanQuestion,
  PlanSaveInput,
  PlanStepDraft,
  PlanValidation,
} from "../contract.ts";
import { actorLabel, incorporateQuestions, isReplacement } from "../questions.ts";
import { intCol, rowsOf } from "./plan-store-columns.ts";
import type { DatabaseSync } from "node:sqlite";
import { readQuestions } from "./plan-store-rows.ts";

const ZERO = 0;

function actorSession(by: Actor): string | null {
  if (by.kind === "judge" || by.kind === "agent") {
    return by.sessionId;
  }
  return null;
}

function replacementRev(
  earlier: Parameters<typeof isReplacement>[typeof ZERO],
  question: PlanQuestion,
  rev: number,
): number | null {
  if (isReplacement(earlier, question)) {
    return rev;
  }
  return null;
}

function insertSteps(db: DatabaseSync, next: Plan, steps: readonly PlanStepDraft[]): void {
  const insertStep = db.prepare(
    "INSERT INTO plan_step (plan_id, rev, key, position, title, repo, depends_on, substeps) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const [position, step] of steps.entries()) {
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

function ensureRuns(db: DatabaseSync, planId: PlanId, steps: readonly PlanStepDraft[]): void {
  const insertRun = db.prepare(
    "INSERT OR IGNORE INTO plan_step_run (plan_id, key, status, releases, verdicts, version) VALUES (?, ?, 'pending', 0, 0, 0)",
  );
  for (const step of steps) {
    insertRun.run(planId, step.key);
  }
}

function writeRevision(db: DatabaseSync, next: Plan, input: PlanSaveInput): void {
  const { revision } = next;
  if (revision === null) {
    throw new Error("created save has no revision");
  }
  db.prepare("UPDATE plan SET status = ?, current_rev = ?, current_hash = ? WHERE id = ?").run(
    next.status,
    next.currentRev,
    next.currentHash,
    next.id,
  );
  db.prepare(
    "INSERT INTO plan_revision (plan_id, number, body, hash, written_by_session, written_by, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    next.id,
    next.currentRev,
    revision.body,
    next.currentHash,
    actorSession(input.by),
    actorLabel(input.by),
    input.at,
  );
  insertSteps(db, next, revision.steps);
  ensureRuns(db, next.id, revision.steps);
}

function replacedSince(db: DatabaseSync, planId: PlanId, baseRev: number): ReadonlySet<number> {
  const rows = rowsOf(
    db.prepare("SELECT number FROM plan_question WHERE plan_id = ? AND replaced_rev >= ?").all(planId, baseRev),
  );
  return new Set(rows.map((row) => intCol(row, "number")));
}

function writeIncorporations(db: DatabaseSync, input: PlanSaveInput, rev: number): void {
  const { planId } = input;
  const stale = replacedSince(db, planId, input.baseRev);
  const numbers = input.incorporates.filter((number) => !stale.has(number));
  const updated = incorporateQuestions(readQuestions(db, planId), numbers, rev);
  const update = db.prepare("UPDATE plan_question SET incorporated_in = ? WHERE plan_id = ? AND number = ?");
  for (const question of updated) {
    update.run(question.incorporatedIn, planId, question.number);
  }
}

function writeQuestions(db: DatabaseSync, before: PlanLifecycle, next: PlanLifecycle): void {
  const { plan } = next;
  const upsertQuestion = db.prepare(
    "INSERT INTO plan_question (plan_id, number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in, replaced_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(plan_id, number) DO UPDATE SET answer = excluded.answer, answered_by = excluded.answered_by, answered_at = excluded.answered_at, incorporated_in = excluded.incorporated_in, replaced_rev = coalesce(excluded.replaced_rev, plan_question.replaced_rev)",
  );
  for (const question of next.questions) {
    const earlier = before.questions.find((item) => item.number === question.number);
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
      replacementRev(earlier, question, plan.currentRev),
    );
  }
}

function writeValidations(db: DatabaseSync, planId: PlanId, validations: readonly PlanValidation[]): void {
  const insertValidation = db.prepare(
    "INSERT OR IGNORE INTO plan_validation (plan_id, rev, session, verdict, concerns, at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const validation of validations) {
    insertValidation.run(
      planId,
      validation.rev,
      validation.session,
      validation.verdict,
      validation.concerns,
      validation.at,
    );
  }
}

function writeDecisions(db: DatabaseSync, planId: PlanId, decisions: readonly PlanDecision[]): void {
  const insertDecision = db.prepare(
    "INSERT INTO plan_decision (plan_id, seq, kind, rev, by, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const decision of decisions) {
    insertDecision.run(planId, decision.seq, decision.kind, decision.rev, decision.by, decision.reason, decision.at);
  }
}

function writeLifecycle(db: DatabaseSync, before: PlanLifecycle, next: PlanLifecycle): void {
  const { plan } = next;
  db.prepare(
    "UPDATE plan SET status = ?, approved_rev = ?, handed_over_rev = ?, skip_reason = ?, ended_at = ? WHERE id = ?",
  ).run(plan.status, plan.approvedRev, plan.handedOverRev, plan.skipReason, plan.endedAt, plan.id);
  writeQuestions(db, before, next);
  writeValidations(db, plan.id, next.validations);
  writeDecisions(db, plan.id, next.decisions.slice(before.decisions.length));
}

function insertPlan(db: DatabaseSync, input: PlanOpenInput): void {
  db.prepare(
    "INSERT INTO plan (id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at) VALUES (?, ?, ?, 'draft', 0, NULL, NULL, NULL, NULL, ?, ?, NULL)",
  ).run(input.id, input.cardId, input.repo, actorLabel(input.by), input.at);
}

export { insertPlan, writeIncorporations, writeLifecycle, writeRevision };
