import { CARD, ONE, PLAN, ZERO } from "./plans-fixture.ts";
import type {
  DispatcherStore,
  RunFinishedFacts,
  RunLauncher,
  RunMint,
  RunSpec,
} from "../../modules/dispatcher/index.ts";
import type { PlanStore, RunId, WorkRequest, WorkRole, WorkRun } from "../../modules/plans/index.ts";
import { dormantSleep, ignore } from "./plans-dispatch-options.ts";
import { runId, workId } from "./plans-move-ids.ts";
import type { DatabaseSync } from "./plans-storage.ts";
import type { DispatchSeedOptions } from "./plans-dispatch-options.ts";
import { Dispatcher } from "../../modules/dispatcher/index.ts";

const PAD = 6;
type RawDb = InstanceType<typeof DatabaseSync>;

interface AnnouncedRun {
  readonly outcome: string;
  readonly runId: RunId;
}

interface DispatchCheckSnapshot {
  readonly announcedRuns: () => readonly AnnouncedRun[];
  readonly holdsOf: (runId: RunId) => number;
  readonly isTokenValid: (token: string) => boolean;
  readonly listRuns: () => readonly WorkRun[];
  readonly listWork: () => readonly WorkRequest[];
  readonly seed: number;
  readonly startedSpecs: () => readonly RunSpec[];
  readonly tokenFor: (runId: RunId) => string | null;
  readonly wakeCount: number;
}

function insertStepHold(raw: Readonly<RawDb>, stepKey: string, session: RunId): void {
  raw
    .prepare(
      "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes) VALUES (?, ?, 'in_progress', ?, NULL, NULL, NULL) ON CONFLICT(plan_id, key) DO UPDATE SET session = excluded.session, status = 'in_progress'",
    )
    .run(PLAN, stepKey, session);
}

function countStepHolds(raw: Readonly<RawDb>, session: RunId): number {
  return raw
    .prepare("SELECT key FROM plan_step_run WHERE plan_id = ? AND (session = ? OR review_session = ?)")
    .all(PLAN, session, session).length;
}

function simWorkInput(input: {
  readonly at: string;
  readonly rev: number;
  readonly role: WorkRole;
  readonly seed: number;
}): {
  readonly at: string;
  readonly brief: string;
  readonly executor: null;
  readonly id: ReturnType<typeof workId>;
  readonly planId: typeof PLAN;
  readonly requestedBy: string;
  readonly resumeFrom: null;
  readonly rev: number;
  readonly role: WorkRole;
  readonly stepKey: string;
} {
  const serial = String(input.rev).padStart(PAD, "0");
  return {
    at: input.at,
    brief: "sim brief",
    executor: null,
    id: workId(`work-${String(input.seed)}-${serial}`),
    planId: PLAN,
    requestedBy: "sim",
    resumeFrom: null,
    rev: input.rev,
    role: input.role,
    stepKey: `step-${serial}`,
  };
}

function makeSimMint(
  seed: number,
  onMint: (id: RunId, token: string) => void,
): () => { readonly runId: RunId; readonly token: string } {
  const state = { counter: ZERO };
  return () => {
    state.counter += ONE;
    const serial = `${String(seed).padStart(PAD, "0")}${String(state.counter).padStart(PAD, "0")}`;
    const id = runId(`simrun${serial}`);
    const token = `simtoken-${serial}`;
    onMint(id, token);
    return { runId: id, token };
  };
}

function closeAll(
  first: { readonly close: () => void },
  second: { readonly close: () => void },
  third: { readonly close: () => void },
): void {
  try {
    first.close();
  } finally {
    try {
      second.close();
    } finally {
      third.close();
    }
  }
}

function buildSnapshot(input: {
  readonly kitchen: {
    readonly listTriggers: (filter: {
      readonly source: "dispatcher";
    }) => readonly { readonly meta: { readonly outcome: string; readonly runId: RunId } }[];
  };
  readonly launcher: { readonly started: readonly RunSpec[] };
  readonly mintedTokens: ReadonlyMap<RunId, string>;
  readonly raw: Readonly<RawDb>;
  readonly seed: number;
  readonly store: {
    readonly authenticateRunToken: (args: { readonly planId: typeof PLAN; readonly token: string }) => {
      readonly kind: string;
    };
    readonly listRuns: (planId: typeof PLAN) => readonly WorkRun[];
    readonly listWork: (planId: typeof PLAN) => readonly WorkRequest[];
  };
  readonly wakeCount: number;
}): DispatchCheckSnapshot {
  return {
    announcedRuns: () => {
      const items: AnnouncedRun[] = [];
      for (const trigger of input.kitchen.listTriggers({ source: "dispatcher" })) {
        items.push({ outcome: trigger.meta.outcome, runId: trigger.meta.runId });
      }
      return items;
    },
    holdsOf: (id) => countStepHolds(input.raw, id),
    isTokenValid: (token) => input.store.authenticateRunToken({ planId: PLAN, token }).kind !== "unauthorized",
    listRuns: () => input.store.listRuns(PLAN),
    listWork: () => input.store.listWork(PLAN),
    seed: input.seed,
    startedSpecs: () => input.launcher.started,
    tokenFor: (id) => input.mintedTokens.get(id) ?? null,
    wakeCount: input.wakeCount,
  };
}

function pickLiveRun(
  runs: readonly WorkRun[],
  liveHandles: readonly string[],
  pick: <Value>(items: readonly Value[]) => Value,
): { readonly handle: string; readonly runId: RunId } | null {
  const live = new Set(liveHandles);
  const candidates: { readonly handle: string; readonly runId: RunId }[] = [];
  for (const run of runs) {
    if (run.handle !== null && live.has(run.handle)) {
      candidates.push({ handle: run.handle, runId: run.id });
    }
  }
  if (candidates.length === ZERO) {
    return null;
  }
  return pick(candidates);
}

function clearQuiesce(
  launcher: { readonly killAll: () => void },
  store: Pick<PlanStore, "liftPauses">,
  at: string,
): void {
  launcher.killAll();
  store.liftPauses(CARD, at);
}

async function quiesceRounds(remaining: number, round: () => Promise<void>, killAll: () => void): Promise<void> {
  if (remaining <= ZERO) {
    return;
  }
  await round();
  killAll();
  await quiesceRounds(remaining - ONE, round, killAll);
}

function buildDispatcher(input: {
  readonly announce: (facts: RunFinishedFacts) => void;
  readonly launcher: RunLauncher;
  readonly mint: RunMint;
  readonly now: () => Date;
  readonly onTrigger: () => void;
  readonly options: DispatchSeedOptions;
  readonly store: DispatcherStore;
}): Dispatcher {
  return new Dispatcher({
    announcer: { announce: input.announce },
    clock: { now: input.now },
    launcher: input.options.shapeLauncher(input.launcher),
    machine: "sim",
    maxRuns: input.options.dispatcherMaxRuns,
    mint: input.mint,
    onError: ignore,
    onTrigger: input.onTrigger,
    scheduler: { sleep: dormantSleep },
    store: input.options.shapeStore(input.store),
    tkUrl: "http://127.0.0.1:1",
  });
}

export { ONE, PLAN, ZERO, openPlan } from "./plans-fixture.ts";
export {
  buildDispatcher,
  buildSnapshot,
  clearQuiesce,
  closeAll,
  insertStepHold,
  makeSimMint,
  pickLiveRun,
  quiesceRounds,
  simWorkInput,
};
export { runFinishedTrigger } from "../../modules/triggers/index.ts";
export type { AnnouncedRun, DispatchCheckSnapshot };
