import type { Actor, NextAction, PlanCommand, PlanLifecycle, PlanView } from "../../modules/plans/index.ts";
import { CARD, ONE, ZERO } from "./plans-fixture.ts";
import { JUDGE, OWNER, ROUTER, runsKept } from "./plans-oracle.ts";
import { cachedStatement, runsSnapshot, snapshot } from "./plans-storage.ts";
import { isLegal, nextActions } from "../../modules/plans/index.ts";
import type { Note } from "./plans-fixture.ts";
import type { Reader } from "./plans-storage.ts";
import type { SeedState } from "./plans-state.ts";
import { lifecycleFromReader } from "./plans-db.ts";

const TODO_ACTORS: Readonly<Record<NextAction["takenBy"], Actor>> = { judge: JUDGE, person: OWNER, router: ROUTER };
type Row = Readonly<Record<string, unknown>>;

interface RowCheck {
  readonly query: string;
  readonly invariant: string;
  readonly detail: string;
  readonly violates: (row: Row) => boolean;
}

const ROW_CHECKS: readonly RowCheck[] = [
  {
    detail: "card has more than one open plan",
    invariant: "INV-019",
    query: "SELECT COUNT(*) AS n FROM plan WHERE status NOT IN ('closed','skipped') GROUP BY card_id",
    violates: (row) => Number(row["n"]) > ONE,
  },
  {
    detail: "approved plan has approved_rev != current_rev",
    invariant: "INV-022",
    query: "SELECT approved_rev, current_rev FROM plan WHERE status = 'approved'",
    violates: (row) => row["approved_rev"] !== row["current_rev"],
  },
  {
    detail: "a session validated its own revision",
    invariant: "INV-020",
    query:
      "SELECT v.session AS session, r.written_by_session AS writer FROM plan_validation v JOIN plan_revision r ON r.plan_id = v.plan_id AND r.number = v.rev",
    violates: (row) => row["writer"] !== null && row["session"] === row["writer"],
  },
  {
    detail: "a session reviewed its own step",
    invariant: "INV-020",
    query: "SELECT session, review_session FROM plan_step_run",
    violates: (row) =>
      row["review_session"] !== null && row["session"] !== null && row["review_session"] === row["session"],
  },
];

const STEP_TODO_KINDS = ["implement", "review", "rework", "merge", "step_failed"] as const;
const STEP_TODOS: ReadonlySet<NextAction["kind"]> = new Set(STEP_TODO_KINDS);
type StepTodo = (typeof STEP_TODO_KINDS)[number];
type NonRevisionTodo = Exclude<NextAction["kind"], "approve" | "hand_over">;

function isStepTodo(kind: NextAction["kind"]): kind is StepTodo {
  return STEP_TODOS.has(kind);
}

function revisionCommand(state: PlanLifecycle, action: NextAction): PlanCommand {
  if (action.kind === "approve") {
    return { kind: "approve", rev: state.plan.currentRev };
  }
  return { kind: "hand_over", rev: state.plan.approvedRev ?? ZERO };
}

function actionCommand(kind: NonRevisionTodo, action: NextAction): PlanCommand {
  if (kind === "answer_question") {
    return { kind, question: action.question ?? ONE };
  }
  if (isStepTodo(kind)) {
    return { kind, stepKey: action.stepKey ?? "" };
  }
  return { kind };
}

function todoCommand(state: PlanLifecycle, action: NextAction): PlanCommand {
  if (action.kind === "approve" || action.kind === "hand_over") {
    return revisionCommand(state, action);
  }
  return actionCommand(action.kind, action);
}

function checkRows(reader: Reader, note: Note): void {
  for (const check of ROW_CHECKS) {
    for (const row of cachedStatement(reader, check.query).all()) {
      if (check.violates(row)) {
        note(check.invariant, check.detail);
      }
    }
  }
}

function checkTodos(view: PlanView, lifecycle: PlanLifecycle, note: Note): void {
  if (JSON.stringify(nextActions(lifecycle)) !== JSON.stringify(view.actions)) {
    note("INV-017", "view actions disagree with nextActions on the stored state");
  }
  for (const action of view.actions) {
    if (!isLegal(lifecycle, todoCommand(lifecycle, action), TODO_ACTORS[action.takenBy]).ok) {
      note("INV-017", `to-do ${action.kind} is not legal for ${action.takenBy}`);
    }
  }
}

function checkView(state: Readonly<SeedState>): void {
  const { store } = state.pickStore();
  const view = store.view(CARD);
  if (view === null) {
    return;
  }
  const lifecycle = lifecycleFromReader(state.reader, view.plan);
  if (lifecycle !== null) {
    checkTodos(view, lifecycle, state.note);
  }
}

interface PriorSnapshots {
  readonly before: string;
  readonly beforeRuns: string;
}

function checkInvariants(state: Readonly<SeedState>, { before, beforeRuns }: PriorSnapshots, op: string): void {
  checkRows(state.reader, state.note);
  if (op === "saveStale" && snapshot(state.reader) !== before) {
    state.note("INV-016", "a stale save changed rows");
  }
  if (op === "saveFresh" && !runsKept(beforeRuns, runsSnapshot(state.reader))) {
    state.note("INV-018", "a save deleted or changed an existing step run");
  }
  checkView(state);
}

export { checkInvariants };
