import type { DispatcherDeps, RunCheck } from "./contract.ts";
import type { RunId, WorkPauseInput, WorkRun } from "../../plans/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";
import { PLAN_LOOP } from "../../plans/index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { classifyFailure } from "./failure-kinds.ts";
import { isChatEntryId } from "../../chat/index.ts";

const EXITED_CONCERN = "run process exited before work finish";
const LONG_RUN_CONCERN = "run exceeded 2 hour limit";
const CARD_PAUSE_REASON = "3 failed runs in a row";
const HOST_PAUSE_KEY = "host";
const ZERO = 0;
const ONE = 1;

interface EndedRun {
  readonly concern: string;
  readonly errorText: string | null;
  readonly run: WorkRun;
}

function longRunNoteId(runId: RunId): ChatEntryId {
  const raw = `longrun-${runId}`;
  if (!isChatEntryId(raw)) {
    throw new Error("generated long-run note id is invalid");
  }
  return raw;
}

function elapsedMs(deps: DispatcherDeps, run: WorkRun): number {
  const started = Date.parse(run.startedAt);
  if (!Number.isFinite(started)) {
    return ZERO;
  }
  return deps.clock.now().getTime() - started;
}

async function stopRunSafely(deps: DispatcherDeps, handle: string | null): Promise<void> {
  if (handle === null) {
    return;
  }
  try {
    await deps.launcher.stopRun(handle);
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    deps.onError(error);
  }
}

async function checkRunSafely(deps: DispatcherDeps, handle: string): Promise<RunCheck | null> {
  try {
    return await deps.launcher.checkRun(handle);
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    deps.onError(error);
    return null;
  }
}

function postLongRunNote(deps: DispatcherDeps, notedRuns: Set<RunId>, run: WorkRun): void {
  if (notedRuns.has(run.id)) {
    return;
  }
  notedRuns.add(run.id);
  if (!deps.notes) {
    return;
  }
  const plan = deps.store.load(run.planId);
  if (plan === null) {
    return;
  }
  deps.notes.post({
    cardId: plan.cardId,
    id: longRunNoteId(run.id),
    text: `${run.role} run ${run.id} has been running for over 30 minutes.`,
  });
}

async function evaluateCheck(deps: DispatcherDeps, run: WorkRun, check: RunCheck): Promise<EndedRun | null> {
  if (check.liveness === "exited") {
    return { concern: check.errorText ?? EXITED_CONCERN, errorText: check.errorText, run };
  }
  if (check.errorText !== null && classifyFailure(check.errorText) === "setup") {
    await stopRunSafely(deps, run.handle);
    return { concern: check.errorText, errorText: check.errorText, run };
  }
  return null;
}

async function probeActiveRun(deps: DispatcherDeps, run: WorkRun): Promise<EndedRun | null> {
  if (run.handle === null) {
    return null;
  }
  const check = await checkRunSafely(deps, run.handle);
  if (check === null) {
    return null;
  }
  return evaluateCheck(deps, run, check);
}

async function followOneRun(deps: DispatcherDeps, notedRuns: Set<RunId>, run: WorkRun): Promise<EndedRun | null> {
  const elapsed = elapsedMs(deps, run);
  if (elapsed >= PLAN_LOOP.stopAfterMs) {
    await stopRunSafely(deps, run.handle);
    return { concern: LONG_RUN_CONCERN, errorText: null, run };
  }
  if (elapsed >= PLAN_LOOP.noteAfterMs) {
    postLongRunNote(deps, notedRuns, run);
  }
  return probeActiveRun(deps, run);
}

interface FailurePauseInput {
  readonly concern: string;
  readonly rawError: string | null;
  readonly run: WorkRun;
}

function pauseForFailure(deps: DispatcherDeps, input: FailurePauseInput): WorkPauseInput | null {
  if (classifyFailure(input.rawError) === "setup") {
    return { key: HOST_PAUSE_KEY, reason: input.concern, scope: "host" };
  }
  const plan = deps.store.load(input.run.planId);
  if (plan === null) {
    return null;
  }
  if (deps.store.consecutiveCardFailures(plan.cardId) + ONE >= PLAN_LOOP.failuresToPause) {
    return { key: plan.cardId, reason: CARD_PAUSE_REASON, scope: "card" };
  }
  return null;
}

export { EXITED_CONCERN, LONG_RUN_CONCERN, followOneRun, longRunNoteId, pauseForFailure };
export type { EndedRun };
