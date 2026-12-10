import type { PlanId, PlanLifecycle, PlanStepDraft } from "../index.ts";
import { SqlitePlanStore } from "../adapters.ts";

type Param = string | number | null;

const FIRST_REV = 1;
const CLEAR_ORDER = [
  "plan_decision",
  "plan_finding",
  "plan_validation",
  "plan_question",
  "plan_step_run",
  "plan_step",
  "plan_revision",
  "plan",
] as const;

function sorted(items: readonly unknown[]): string[] {
  return items.map((item) => JSON.stringify(item)).toSorted();
}

export function canonical(state: PlanLifecycle | null): string {
  if (state === null) {
    return "none";
  }
  return JSON.stringify({
    decisions: sorted(state.decisions),
    handedSteps: state.handedSteps,
    plan: state.plan,
    questions: state.questions,
    stepRuns: sorted(state.stepRuns),
    validations: sorted(state.validations),
    writer: state.currentWrittenBySession,
  });
}

export class SeededStore extends SqlitePlanStore {
  private readonly statements = new Map<string, ReturnType<SqlitePlanStore["db"]["prepare"]>>();

  public constructor() {
    super(":memory:");
  }

  public seed(state: PlanLifecycle): void {
    this.db.exec("BEGIN");
    for (const table of CLEAR_ORDER) {
      this.db.exec(`DELETE FROM ${table}`);
    }
    this.seedPlan(state);
    this.seedRevisions(state);
    this.seedRuns(state);
    this.seedQuestions(state);
    this.seedValidations(state);
    this.seedDecisions(state);
    this.db.exec("COMMIT");
  }

  public readBack(planId: PlanId): PlanLifecycle | null {
    const plan = this.load(planId);
    if (plan === null) {
      return null;
    }
    return this.readLifecycle(plan);
  }

  private run(sql: string, ...params: readonly Param[]): void {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    statement.run(...params);
  }

  private seedPlan(state: PlanLifecycle): void {
    const { plan } = state;
    this.run(
      "INSERT INTO plan (id, card_id, repo, status, current_rev, current_hash, approved_rev, handed_over_rev, skip_reason, opened_by, opened_at, ended_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)",
      plan.id,
      plan.cardId,
      plan.status,
      plan.currentRev,
      plan.currentHash,
      plan.approvedRev,
      plan.handedOverRev,
      plan.openedBy,
      plan.openedAt,
    );
  }

  private seedRevisions(state: PlanLifecycle): void {
    const { plan } = state;
    for (let rev = FIRST_REV; rev <= plan.currentRev; rev += FIRST_REV) {
      let writer: string | null = null;
      if (rev === plan.currentRev) {
        writer = state.currentWrittenBySession;
      }
      this.run(
        "INSERT INTO plan_revision (plan_id, number, body, hash, written_by_session, written_by, saved_at) VALUES (?, ?, 'Body', ?, ?, 'github:1', ?)",
        plan.id,
        rev,
        `hash-${String(rev)}`,
        writer,
        plan.openedAt,
      );
    }
    if (plan.revision !== null) {
      this.seedSteps(state, plan.currentRev, plan.revision.steps);
    }
    if (plan.handedOverRev !== null) {
      this.seedSteps(state, plan.handedOverRev, state.handedSteps);
    }
  }

  private seedSteps(state: PlanLifecycle, rev: number, steps: readonly PlanStepDraft[]): void {
    for (const [position, step] of steps.entries()) {
      this.run(
        "INSERT OR IGNORE INTO plan_step (plan_id, rev, key, position, title, repo, depends_on, substeps) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        state.plan.id,
        rev,
        step.key,
        position,
        step.title,
        step.repo,
        JSON.stringify(step.dependsOn),
        JSON.stringify(step.substeps),
      );
    }
  }

  private seedRuns(state: PlanLifecycle): void {
    for (const run of state.stepRuns) {
      this.run(
        "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes, releases, verdicts, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        state.plan.id,
        run.key,
        run.status,
        run.session,
        run.reviewSession,
        run.prUrl,
        run.notes,
        run.releases,
        run.verdicts,
        run.version,
      );
    }
  }

  private seedQuestions(state: PlanLifecycle): void {
    for (const question of state.questions) {
      this.run(
        "INSERT INTO plan_question (plan_id, number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        state.plan.id,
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
  }

  private seedValidations(state: PlanLifecycle): void {
    for (const validation of state.validations) {
      this.run(
        "INSERT OR REPLACE INTO plan_validation (plan_id, rev, session, verdict, concerns, at) VALUES (?, ?, ?, ?, '', ?)",
        state.plan.id,
        validation.rev,
        validation.session,
        validation.verdict,
        validation.at,
      );
      for (const finding of validation.findings) {
        this.run(
          "INSERT OR REPLACE INTO plan_finding (plan_id, rev, number, session, level, text, addressed_rev, ignored_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          state.plan.id,
          finding.rev,
          finding.number,
          validation.session,
          finding.level,
          finding.text,
          finding.addressedRev,
          finding.ignoredReason,
        );
      }
    }
  }

  private seedDecisions(state: PlanLifecycle): void {
    for (const decision of state.decisions) {
      this.run(
        "INSERT INTO plan_decision (plan_id, seq, kind, rev, by, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        state.plan.id,
        decision.seq,
        decision.kind,
        decision.rev,
        decision.by,
        decision.reason,
        decision.at,
      );
    }
  }
}
