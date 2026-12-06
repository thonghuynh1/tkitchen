import { AT, ZERO, otherAgent } from "./brain-agreement-actors.ts";
import type { ActOutcome, PlanLifecycle } from "../index.ts";
import { FIXTURE, convert } from "./brain-agreement-model.ts";
import type { PlanCase, StepCase } from "./brain-agreement-actions.ts";
import { SeededStore, canonical } from "./seeded-store.ts";
import { applyPlanAction, applyStepAction, isLegal } from "../index.ts";
import { checkTodos, checkWorkMoves } from "./brain-agreement-moves.ts";
import { planCases, stepCases } from "./brain-agreement-actions.ts";

type Note = (label: string) => void;
interface SeededCase {
  readonly state: PlanLifecycle;
  readonly store: SeededStore;
}

const FAILURE_CAP = 25;

class FailureNotes {
  public readonly failures: string[] = [];

  public record(index: number, label: string, state: PlanLifecycle): void {
    if (this.failures.length < FAILURE_CAP) {
      this.failures.push(
        `#${String(index)} ${label} status=${state.plan.status} rev=${String(state.plan.currentRev)} handed=${JSON.stringify(state.handedSteps.map((step) => step.key))} runs=${JSON.stringify(state.stepRuns)} q=${JSON.stringify(state.questions)} v=${JSON.stringify(state.validations)} d=${JSON.stringify(state.decisions)}`,
      );
    }
  }
}

function storeDone(seeded: SeededCase, run: () => ActOutcome): boolean {
  const done = run().kind === "done";
  if (done) {
    seeded.store.seed(seeded.state);
  }
  return done;
}

function checkPlanCase(seeded: SeededCase, row: PlanCase, note: Note): void {
  const { state, store } = seeded;
  let { by } = row;
  if (row.command.kind === "verify") {
    by = otherAgent(state.currentWrittenBySession);
  }
  const action = { action: row.action, at: AT, by, planId: state.plan.id };
  const done = applyPlanAction(state, action).kind === "done";
  const legal = isLegal(state, row.command, by).ok;
  const stored = storeDone(seeded, () => store.act(action));
  if (done !== legal || stored !== legal) {
    note(`act ${row.action.kind} by ${by.kind} done=${String(done)} store=${String(stored)} legal=${String(legal)}`);
  }
}

function checkStepCase(seeded: SeededCase, row: StepCase, note: Note): number {
  const { state, store } = seeded;
  const action = {
    action: row.action,
    by: row.by,
    expectedVersion: row.command.expectedVersion,
    key: row.command.stepKey,
  };
  const done = applyStepAction(state, action).kind === "done";
  const legal = isLegal(state, row.command, row.by).ok;
  const stored = storeDone(seeded, () => store.stepAct({ ...action, at: AT, planId: state.plan.id }));
  if (done !== legal || stored !== legal) {
    note(
      `stepAct ${row.action.kind} on ${action.key} by ${row.by.kind} done=${String(done)} store=${String(stored)} legal=${String(legal)}`,
    );
  }
  return Number(stored && row.command.kind === "approve_review");
}

function checkStepCases(seeded: SeededCase, note: Note): number {
  let acceptedVerdicts = ZERO;
  for (const run of seeded.state.stepRuns) {
    for (const row of stepCases(run)) {
      acceptedVerdicts += checkStepCase(seeded, row, note);
    }
  }
  return acceptedVerdicts;
}

function checkState(seeded: SeededCase, note: Note): number {
  const { state, store } = seeded;
  store.seed(state);
  if (canonical(store.readBack(state.plan.id)) !== canonical(state)) {
    note("the SQLite round trip changed the state");
  }
  checkTodos(state, note);
  for (const row of planCases(state)) {
    checkPlanCase(seeded, row, note);
  }
  const acceptedVerdicts = checkStepCases(seeded, note);
  checkWorkMoves(state, note);
  return acceptedVerdicts;
}

function auditAgreement(): { readonly acceptedVerdicts: number; readonly failures: readonly string[] } {
  const notes = new FailureNotes();
  let acceptedVerdicts = ZERO;
  const store = new SeededStore();
  try {
    for (const [index, model] of FIXTURE.entries()) {
      const state = convert(model);
      acceptedVerdicts += checkState({ state, store }, (label) => {
        notes.record(index, label, state);
      });
    }
    return { acceptedVerdicts, failures: notes.failures };
  } finally {
    store.close();
  }
}

export { auditAgreement };
