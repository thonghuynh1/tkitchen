import { decisions, handedSteps, questions, stepRuns, traceWriter, validations } from "./plans-db-rows.ts";
import type { PlanLifecycle } from "../../modules/plans/index.ts";
import type { Reader } from "./plans-db-rows.ts";

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

function lifecycleFromReader(db: Reader, plan: PlanLifecycle["plan"] | null): PlanLifecycle | null {
  if (plan === null) {
    return null;
  }
  return {
    currentWrittenBySession: traceWriter(db, plan.id, plan.currentRev),
    decisions: decisions(db, plan.id),
    handedSteps: handedSteps(db, plan.id, plan.handedOverRev),
    plan,
    questions: questions(db, plan.id),
    stepRuns: stepRuns(db, plan.id),
    validations: validations(db, plan.id),
  };
}

function lifecycleFromDb(dbPath: string, plan: PlanLifecycle["plan"] | null): PlanLifecycle | null {
  if (plan === null) {
    return null;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return lifecycleFromReader(db, plan);
  } finally {
    db.close();
  }
}

type Letter = "A" | "B";
type Sessions = Readonly<Record<Letter, string>>;
type Verdict = PlanLifecycle["validations"][number]["verdict"];
type Validated = Readonly<{ by: Letter; verdict: Verdict }>;
type Run = PlanLifecycle["stepRuns"][number];
type ModelRun = Readonly<Pick<Run, "releases" | "status" | "verdicts"> & { session: Letter | null }>;
interface Revision {
  readonly content: string;
  readonly rejected: boolean;
  readonly validation: Validated | null;
  readonly verdict: Verdict | null;
  readonly writer: Letter | null;
}
interface ModelPlan {
  readonly approvedRev: number | null;
  readonly contents: readonly (string | null)[];
  readonly escalated: boolean;
  readonly forced: boolean;
  readonly handedOverRev: number | null;
  readonly incorporated: boolean;
  readonly notReadyStreak: number;
  readonly question: "none" | "open" | "answered";
  readonly rejected: readonly boolean[];
  readonly rev: number;
  readonly runs: Readonly<Record<string, ModelRun>>;
  readonly status: string;
  readonly validation: readonly (Validated | null)[];
  readonly writers: readonly (Letter | null)[];
}
type Projection = Readonly<{ plan: ModelPlan; selfReview: boolean; selfVerify: boolean }>;
const ZERO = 0;
const ONE = 1;
const FULL_STEP_COUNT = 2;
const ESCALATE_AFTER = 2;

function traceLetter(session: string | null, sessions: Sessions): Letter | null {
  if (session === sessions.A) {
    return "A";
  }
  if (session === sessions.B) {
    return "B";
  }
  return null;
}
function traceContent(db: Reader, plan: PlanLifecycle["plan"]["id"], rev: number): string {
  const rows = db.prepare("SELECT key FROM plan_step WHERE plan_id = ? AND rev = ? ORDER BY position").all(plan, rev);
  if (rows.length === FULL_STEP_COUNT) {
    return "full";
  }
  return "short";
}
function validationOf(by: Letter | null, verdict: Verdict | null): Validated | null {
  if (by === null || verdict === null) {
    return null;
  }
  return { by, verdict };
}
function projectRevision(
  db: Reader,
  state: PlanLifecycle,
  { rev, sessions }: Readonly<{ rev: number; sessions: Sessions }>,
): Revision {
  const { session, verdict } = state.validations.find((item) => item.rev === rev) ?? { session: null, verdict: null };
  return {
    content: traceContent(db, state.plan.id, rev),
    rejected: state.decisions.some((decision) => decision.kind === "reject" && decision.rev === rev),
    validation: validationOf(traceLetter(session, sessions), verdict),
    verdict,
    writer: traceLetter(traceWriter(db, state.plan.id, rev), sessions),
  };
}
function notReadyStreak(revs: readonly Revision[]): number {
  let streak = ZERO;
  for (const { verdict } of revs) {
    if (verdict === "ready") {
      streak = ZERO;
    }
    if (verdict === "not_ready") {
      streak += ONE;
    }
  }
  return streak;
}
function questionStatus(question: PlanLifecycle["questions"][number] | null): ModelPlan["question"] {
  if (!question) {
    return "none";
  }
  if (question.answer === null) {
    return "open";
  }
  return "answered";
}
function traceRuns(state: PlanLifecycle, sessions: Sessions): ModelPlan["runs"] {
  return Object.fromEntries(
    state.stepRuns.map(({ key, releases, session, status, verdicts }: Run) => [
      key,
      {
        releases,
        session: traceLetter(session, sessions),
        status,
        verdicts,
      },
    ]),
  );
}
function tracePlan(db: Reader, state: PlanLifecycle, sessions: Sessions): ModelPlan {
  const {
    plan,
    questions: [asked],
  } = state;
  const { answer, incorporatedIn } = asked ?? { answer: null, incorporatedIn: null };
  const revs = Array.from({ length: plan.currentRev }, (_unused, index) =>
    projectRevision(db, state, { rev: index + ONE, sessions }),
  );
  const streak = notReadyStreak(revs);
  return {
    approvedRev: plan.approvedRev,
    contents: [null, ...revs.map(({ content }) => content)],
    escalated: streak >= ESCALATE_AFTER,
    forced: false,
    handedOverRev: plan.handedOverRev,
    incorporated: answer === null || incorporatedIn !== null,
    notReadyStreak: streak,
    question: questionStatus(asked ?? null),
    rejected: [false, ...revs.map(({ rejected }) => rejected)],
    rev: plan.currentRev,
    runs: traceRuns(state, sessions),
    status: plan.status,
    validation: [null, ...revs.map(({ validation }) => validation)],
    writers: [null, ...revs.map(({ writer }) => writer)],
  };
}
function traceProjection(dbPath: string, state: PlanLifecycle, sessions: Sessions): Projection {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      plan: tracePlan(db, state, sessions),
      selfReview: state.stepRuns.some((run: Run) => run.reviewSession !== null && run.reviewSession === run.session),
      selfVerify: state.validations.some(
        ({ session, rev }: PlanLifecycle["validations"][number]) =>
          traceLetter(session, sessions) === traceLetter(traceWriter(db, state.plan.id, rev), sessions),
      ),
    };
  } finally {
    db.close();
  }
}
export { lifecycleFromDb, lifecycleFromReader, traceProjection };
