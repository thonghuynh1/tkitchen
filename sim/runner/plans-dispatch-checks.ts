import type { AnnouncedRun, DispatchCheckSnapshot } from "./plans-dispatch-helpers.ts";
import { ONE, ZERO } from "./plans-dispatch-helpers.ts";
import type { RunId, WorkRun } from "../../modules/plans/index.ts";
import { DISPATCH_MAX_RUNS } from "./plans-dispatch-options.ts";
import type { RunSpec } from "../../modules/dispatcher/index.ts";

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
  const token = ctx.tokenFor(run.id);
  if (token !== null && ctx.isTokenValid(token)) {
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

function countAnnouncements(entries: readonly AnnouncedRun[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.runId, (counts.get(entry.runId) ?? ZERO) + ONE);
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
  for (const entry of countAnnouncements(ctx.announcedRuns())) {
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

function isFailedRun(run: WorkRun | null): boolean {
  if (run === null) {
    return false;
  }
  return run.status === "failed" && run.outcome === "failed";
}

function checkFailedRunAndTrigger(input: {
  readonly announced: readonly AnnouncedRun[];
  readonly id: RunId;
  readonly label: string;
  readonly runs: readonly WorkRun[];
  readonly seed: number;
}): readonly string[] {
  const { announced, id, label, runs, seed } = input;
  const run = runs.find((candidate) => candidate.id === id) ?? null;
  if (!isFailedRun(run)) {
    return [formatNote(seed, label, `INV-026 run ${id} did not end failed`)];
  }
  const matched = announced.filter((entry) => entry.runId === id && entry.outcome === "failed");
  if (matched.length !== ONE) {
    return [formatNote(seed, label, `INV-026 run ${id} expected 1 failure Trigger, got ${String(matched.length)}`)];
  }
  return [];
}

function checkSwept(
  ctx: DispatchCheckSnapshot,
  input: { readonly before: readonly RunId[]; readonly wakesAdded: number },
): readonly string[] {
  const announced = ctx.announcedRuns();
  const runs = ctx.listRuns();
  const found: string[] = [];
  for (const id of input.before) {
    found.push(...checkFailedRunAndTrigger({ announced, id, label: "restart", runs, seed: ctx.seed }));
  }
  if (input.before.length > ZERO && input.wakesAdded < input.before.length) {
    found.push(formatNote(ctx.seed, "restart", "PRG-005 startup sweep did not wake for every failed pre-crash run"));
  }
  return found;
}

function checkKilledRun(
  ctx: DispatchCheckSnapshot,
  input: { readonly runId: RunId; readonly wakesAdded: number },
): readonly string[] {
  const found = [
    ...checkFailedRunAndTrigger({
      announced: ctx.announcedRuns(),
      id: input.runId,
      label: "kill",
      runs: ctx.listRuns(),
      seed: ctx.seed,
    }),
  ];
  if (input.wakesAdded < ONE) {
    found.push(formatNote(ctx.seed, "kill", `PRG-005 killed run ${input.runId} did not wake on failure`));
  }
  return found;
}

function isOpenWork(status: string): boolean {
  return status === "requested" || status === "starting" || status === "running";
}

function isUnannouncedEnd(run: WorkRun, announced: ReadonlySet<string>): boolean {
  return !isActive(run) && (!announced.has(run.id) || run.triggerEmittedAt === null);
}

function checkUnfinishedWork(ctx: DispatchCheckSnapshot): readonly string[] {
  const found: string[] = [];
  for (const work of ctx.listWork()) {
    if (isOpenWork(work.status)) {
      found.push(formatNote(ctx.seed, "quiescent", `PRG-005 work ${work.id} never reached an end (${work.status})`));
    }
  }
  return found;
}

function checkProgress(ctx: DispatchCheckSnapshot): readonly string[] {
  const announced = new Set(ctx.announcedRuns().map((entry) => entry.runId));
  const found = [...checkUnfinishedWork(ctx)];
  for (const run of ctx.listRuns()) {
    if (isUnannouncedEnd(run, announced)) {
      found.push(formatNote(ctx.seed, "quiescent", `PRG-005 ended run ${run.id} was never announced`));
    }
  }
  if (ctx.wakeCount < announced.size) {
    found.push(formatNote(ctx.seed, "quiescent", "PRG-005 fewer router wakes than announced runs"));
  }
  return found;
}

export { checkInvariants, checkKilledRun, checkProgress, checkSwept };
export {
  ONE,
  PLAN,
  ZERO,
  buildDispatcher,
  buildSnapshot,
  clearQuiesce,
  closeAll,
  insertStepHold,
  makeSimMint,
  openPlan,
  pickLiveRun,
  quiesceRounds,
  runFinishedTrigger,
  simWorkInput,
} from "./plans-dispatch-helpers.ts";
export type { DispatchCheckSnapshot } from "./plans-dispatch-helpers.ts";
