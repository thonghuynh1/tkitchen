import { ONE, PLAN, ZERO } from "./plans-fixture.ts";
import type { RunId, WorkRequest, WorkRole, WorkRun } from "../../modules/plans/index.ts";
import { runId, workId } from "./plans-move-ids.ts";
import { DISPATCH_MAX_RUNS } from "./plans-dispatch-options.ts";
import type { DatabaseSync } from "./plans-storage.ts";
import type { RunSpec } from "../../modules/dispatcher/index.ts";

const PAD = 6;
type RawDb = InstanceType<typeof DatabaseSync>;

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

interface DispatchCheckSnapshot {
  readonly announcedRunIds: () => readonly string[];
  readonly holdsOf: (runId: RunId) => number;
  readonly isTokenValid: (token: string) => boolean;
  readonly listRuns: () => readonly WorkRun[];
  readonly listWork: () => readonly WorkRequest[];
  readonly seed: number;
  readonly startedSpecs: () => readonly RunSpec[];
}

function makeSimMint(seed: number): () => { readonly runId: RunId; readonly token: string } {
  const state = { counter: ZERO };
  return () => {
    state.counter += ONE;
    const serial = `${String(seed).padStart(PAD, "0")}${String(state.counter).padStart(PAD, "0")}`;
    return { runId: runId(`simrun${serial}`), token: `simtoken-${serial}` };
  };
}

function isActive(run: WorkRun): boolean {
  return run.status === "starting" || run.status === "running";
}

function formatNote(seed: number, label: string, detail: string): string {
  return `seed ${String(seed)} ${label}: ${detail}`;
}

function checkDuplicateWorkRuns(seed: number, label: string, runs: readonly WorkRun[]): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.workId)) {
      found.push(formatNote(seed, label, `INV-023 work ${run.workId} has more than one run`));
    }
    seen.add(run.workId);
  }
  return found;
}

function checkDuplicateLaunches(seed: number, label: string, specs: readonly RunSpec[]): readonly string[] {
  const found: string[] = [];
  const launched = new Set<string>();
  for (const spec of specs) {
    if (launched.has(spec.workId)) {
      found.push(formatNote(seed, label, `INV-023 work ${spec.workId} was launched twice`));
    }
    launched.add(spec.workId);
  }
  return found;
}

function checkEndedToken(ctx: DispatchCheckSnapshot, label: string, run: WorkRun): readonly string[] {
  const spec = ctx.startedSpecs().find((candidate) => candidate.runId === run.id) ?? null;
  if (spec !== null && ctx.isTokenValid(spec.token)) {
    return [formatNote(ctx.seed, label, `INV-026 ended run ${run.id} still accepts its token`)];
  }
  return [];
}

function checkEndedRun(ctx: DispatchCheckSnapshot, label: string, run: WorkRun): readonly string[] {
  if (isActive(run)) {
    return [];
  }
  const found = [...checkEndedToken(ctx, label, run)];
  if (ctx.holdsOf(run.id) > ZERO) {
    found.push(formatNote(ctx.seed, label, `INV-026 ended run ${run.id} still holds a step`));
  }
  return found;
}

function countAnnouncements(ids: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const id of ids) {
    counts.set(id, (counts.get(id) ?? ZERO) + ONE);
  }
  return counts;
}

function checkOneAnnouncement(input: {
  readonly entry: readonly [string, number];
  readonly label: string;
  readonly runs: readonly WorkRun[];
  readonly seed: number;
}): readonly string[] {
  const { entry, label, runs, seed } = input;
  const [id, count] = entry;
  const found: string[] = [];
  if (count > ONE) {
    found.push(formatNote(seed, label, `INV-027 run ${id} has ${String(count)} run finished Triggers`));
  }
  const run = runs.find((candidate) => candidate.id === id) ?? null;
  if (run === null || isActive(run)) {
    found.push(formatNote(seed, label, `INV-027 run ${id} was announced before it ended`));
  }
  return found;
}

function checkAnnounced(ctx: DispatchCheckSnapshot, label: string, runs: readonly WorkRun[]): readonly string[] {
  const found: string[] = [];
  for (const entry of countAnnouncements(ctx.announcedRunIds())) {
    found.push(...checkOneAnnouncement({ entry, label, runs, seed: ctx.seed }));
  }
  return found;
}

function checkInvariants(ctx: DispatchCheckSnapshot, label: string): readonly string[] {
  const runs = ctx.listRuns();
  const found: string[] = [];
  if (runs.filter((run) => isActive(run)).length > DISPATCH_MAX_RUNS) {
    found.push(formatNote(ctx.seed, label, "INV-023 more active runs than MAX_RUNS"));
  }
  found.push(
    ...checkDuplicateWorkRuns(ctx.seed, label, runs),
    ...checkDuplicateLaunches(ctx.seed, label, ctx.startedSpecs()),
  );
  for (const run of runs) {
    found.push(...checkEndedRun(ctx, label, run));
  }
  found.push(...checkAnnounced(ctx, label, runs));
  return found;
}

function checkOneSwept(input: {
  readonly announced: ReadonlySet<string>;
  readonly id: RunId;
  readonly runs: readonly WorkRun[];
  readonly seed: number;
}): readonly string[] {
  const { announced, id, runs, seed } = input;
  const run = runs.find((candidate) => candidate.id === id) ?? null;
  if (run === null || isActive(run)) {
    return [formatNote(seed, "restart", `INV-026 pre-crash run ${id} is still active after the startup sweep`)];
  }
  if (!announced.has(id)) {
    return [formatNote(seed, "restart", `INV-026 pre-crash run ${id} has no failure Trigger after the startup sweep`)];
  }
  return [];
}

function checkSwept(ctx: DispatchCheckSnapshot, before: readonly RunId[]): readonly string[] {
  const announced = new Set(ctx.announcedRunIds());
  const runs = ctx.listRuns();
  const found: string[] = [];
  for (const id of before) {
    found.push(...checkOneSwept({ announced, id, runs, seed: ctx.seed }));
  }
  return found;
}

function isOpenWork(status: string): boolean {
  return status === "requested" || status === "starting" || status === "running";
}

function isUnannouncedEnd(run: WorkRun, announced: ReadonlySet<string>): boolean {
  return !isActive(run) && (!announced.has(run.id) || run.triggerEmittedAt === null);
}

function checkProgress(ctx: DispatchCheckSnapshot): readonly string[] {
  const announced = new Set(ctx.announcedRunIds());
  const found: string[] = [];
  for (const work of ctx.listWork()) {
    if (isOpenWork(work.status)) {
      found.push(formatNote(ctx.seed, "quiescent", `PRG-005 work ${work.id} never reached an end (${work.status})`));
    }
  }
  for (const run of ctx.listRuns()) {
    if (isUnannouncedEnd(run, announced)) {
      found.push(formatNote(ctx.seed, "quiescent", `PRG-005 ended run ${run.id} was never announced`));
    }
  }
  return found;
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
    }) => readonly { readonly meta: { readonly runId: RunId } }[];
  };
  readonly launcher: { readonly started: readonly RunSpec[] };
  readonly raw: Readonly<RawDb>;
  readonly seed: number;
  readonly store: {
    readonly authenticateRunToken: (args: { readonly planId: typeof PLAN; readonly token: string }) => {
      readonly kind: string;
    };
    readonly listRuns: (planId: typeof PLAN) => readonly WorkRun[];
    readonly listWork: (planId: typeof PLAN) => readonly WorkRequest[];
  };
}): DispatchCheckSnapshot {
  return {
    announcedRunIds: () => {
      const ids: string[] = [];
      for (const trigger of input.kitchen.listTriggers({ source: "dispatcher" })) {
        ids.push(trigger.meta.runId);
      }
      return ids;
    },
    holdsOf: (id) => countStepHolds(input.raw, id),
    isTokenValid: (token) => input.store.authenticateRunToken({ planId: PLAN, token }).kind !== "unauthorized",
    listRuns: () => input.store.listRuns(PLAN),
    listWork: () => input.store.listWork(PLAN),
    seed: input.seed,
    startedSpecs: () => input.launcher.started,
  };
}

export { ONE, PLAN, ZERO, openPlan } from "./plans-fixture.ts";
export {
  buildSnapshot,
  checkInvariants,
  checkProgress,
  checkSwept,
  closeAll,
  insertStepHold,
  makeSimMint,
  simWorkInput,
};
export { runFinishedTrigger } from "../../modules/triggers/index.ts";
export type { DispatchCheckSnapshot };
