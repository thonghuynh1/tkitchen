import { AGENT, JUDGE, OWNER, REVIEWER, ROUTER, guardStore, runsKept } from "./plans-oracle.ts";
import { AT, CARD, DRAFT_A, HALF, ONE, PLAN, SUBMIT_STEP, ZERO, act, isOpen, stepByKey } from "./plans-fixture.ts";
import type { ActOutcome, PlanLifecycle, SaveOutcome, StepActInput, StepStatus } from "../../modules/plans/index.ts";
import type { StepEntry, StepMove } from "./plans-fixture.ts";
import { runsSnapshot, snapshot } from "./plans-storage.ts";
import type { SeedState } from "./plans-state.ts";
import type { SimStore } from "./plans-storage.ts";
import { holdWriteLock } from "./plans-contention.ts";
import { lifecycleFromReader } from "./plans-db.ts";

const LOCK_HOLD_MS = 5;
const BUSY_RETRY_FLOOR_MS = 20;
const BUSY_TIMEOUT_MS = 5000;
const RACE_MOVES: Readonly<Record<StepStatus, StepMove | null>> = {
  awaiting_merge: { action: { kind: "merged" }, by: ROUTER },
  changes_requested: { action: { kind: "rework" }, by: AGENT },
  done: null,
  failed: { action: { kind: "retry" }, by: OWNER },
  in_progress: { action: SUBMIT_STEP, by: AGENT },
  in_review: { action: { kind: "approve_review" }, by: REVIEWER },
  pending: { action: { kind: "start" }, by: AGENT },
  ready_for_review: { action: { kind: "review_start" }, by: REVIEWER },
};

type Connection = Readonly<SimStore>;
type RaceStores = readonly [Connection, Connection];

function bothStores(state: Readonly<SeedState>): RaceStores {
  return [state.at(ZERO), state.at(ONE)];
}

function commitOrder(state: Readonly<SeedState>, stores: RaceStores): RaceStores {
  if (state.rng.next() < HALF) {
    return stores;
  }
  const [first, second] = stores;
  return [second, first];
}

interface SaveAttempt {
  readonly baseRev: number;
  readonly stepIndex: number;
}

interface SaveRace {
  readonly won: SaveOutcome;
  readonly lost: SaveOutcome;
  readonly afterWinner: string;
}

function racingSave(store: Connection, attempt: SaveAttempt, label: string): SaveOutcome {
  return store.save({
    at: AT,
    baseRev: attempt.baseRev,
    by: JUDGE,
    draft: { body: `Race ${String(attempt.stepIndex)} ${label}`, steps: DRAFT_A.steps },
    incorporates: [],
    planId: PLAN,
  });
}

function checkRacingSaves(state: Readonly<SeedState>, { won, lost, afterWinner }: SaveRace): void {
  if (won.kind !== "created") {
    state.note("INV-016", `the first of two racing saves did not commit: ${won.kind}`);
  }
  if (lost.kind === "created" || snapshot(state.reader) !== afterWinner) {
    state.note(
      "INV-016",
      `a save from a snapshot taken before the other connection committed went through: ${lost.kind}`,
    );
  } else if (lost.kind === "conflict") {
    state.record("staleSnapshotSave");
  }
}

function commitRacingSaves(state: Readonly<SeedState>, stores: RaceStores, baseRev: number): void {
  const [winner, loser] = commitOrder(state, stores);
  const beforeRuns = runsSnapshot(state.reader);
  const attempt = { baseRev, stepIndex: state.stepIndex };
  const won = racingSave(winner, attempt, "winner");
  const afterWinner = snapshot(state.reader);
  const lost = racingSave(loser, attempt, "loser");
  checkRacingSaves(state, { afterWinner, lost, won });
  if (!runsKept(beforeRuns, runsSnapshot(state.reader))) {
    state.note("INV-018", "a racing save deleted or changed an existing step run");
  }
}

function raceSave(state: Readonly<SeedState>): void {
  const stores = bothStores(state);
  const [first] = stores;
  const seen = first.load(PLAN);
  if (isOpen(seen)) {
    commitRacingSaves(state, stores, seen.currentRev);
  }
}

function stepInput(entry: StepEntry): StepActInput | null {
  const move = RACE_MOVES[entry.run.status];
  if (move === null) {
    return null;
  }
  return {
    action: move.action,
    at: AT,
    by: move.by,
    expectedVersion: entry.run.version,
    key: entry.def.key,
    planId: PLAN,
  };
}

function racingStep(state: Readonly<SeedState>, stores: RaceStores): StepActInput | null {
  const [first, second] = stores;
  const seen = first.view(CARD);
  const alsoSeen = second.view(CARD);
  if (seen === null) {
    return null;
  }
  const entry = seen.steps[state.rng.nextInt(Math.max(seen.steps.length, ONE))];
  if (!entry || stepByKey(alsoSeen, entry.def.key) === null) {
    return null;
  }
  return stepInput(entry);
}

function checkRacingSteps(state: Readonly<SeedState>, lost: ActOutcome, afterWinner: string): void {
  if (lost.kind === "done" || snapshot(state.reader) !== afterWinner) {
    state.note("INV-021", `two step writes read at one version both reached the store: ${lost.kind}`);
  } else if (lost.kind === "stale") {
    state.record("sameVersionStepRace");
  }
}

function commitRacingSteps(state: Readonly<SeedState>, stores: RaceStores, input: StepActInput): void {
  const [first] = stores;
  function readState(): PlanLifecycle | null {
    return lifecycleFromReader(state.reader, first.load(PLAN));
  }
  const [winner, loser] = commitOrder(state, stores);
  if (guardStore(winner, readState, state.note).stepAct(input).kind !== "done") {
    return;
  }
  const afterWinner = snapshot(state.reader);
  const lost = guardStore(loser, readState, state.note).stepAct(input);
  checkRacingSteps(state, lost, afterWinner);
}

function raceStep(state: Readonly<SeedState>): void {
  const stores = bothStores(state);
  const input = racingStep(state, stores);
  if (input !== null) {
    commitRacingSteps(state, stores, input);
  }
}

function questionCount(store: Connection): number {
  const view = store.view(CARD);
  if (view === null) {
    return ZERO;
  }
  return view.questions.length;
}

function writeQuestion(store: Connection, lock: ReturnType<typeof holdWriteLock>): ActOutcome {
  try {
    return act(store, { action: { kind: "question", options: ["a"], text: "Busy?" }, by: JUDGE });
  } finally {
    lock.released();
    store.setBusyTimeout(BUSY_TIMEOUT_MS);
  }
}

function writeWhileBusy(
  store: Connection,
  dbPath: string,
): { readonly outcome: ActOutcome; readonly waitedMs: number } {
  store.setBusyTimeout(ZERO);
  const lock = holdWriteLock(dbPath, LOCK_HOLD_MS);
  const startedAt = performance.now();
  const outcome = writeQuestion(store, lock);
  return { outcome, waitedMs: performance.now() - startedAt };
}

function busyWrite(state: Readonly<SeedState>): void {
  const { store } = state.pickStore();
  if (!isOpen(store.load(PLAN))) {
    return;
  }
  const questionsBefore = questionCount(store);
  const { outcome, waitedMs } = writeWhileBusy(store, state.dbPath);
  const questionsAfter = questionCount(store);
  if (outcome.kind !== "done" || questionsAfter !== questionsBefore + ONE) {
    state.note("INV-021", `a command waiting on another connection's write lock did not land once: ${outcome.kind}`);
  } else if (waitedMs >= BUSY_RETRY_FLOOR_MS) {
    state.record("busyFromOtherConnection");
  }
}

const RACE_OPS = { busyWrite, raceSave, raceStep } as const;

export { RACE_OPS };
