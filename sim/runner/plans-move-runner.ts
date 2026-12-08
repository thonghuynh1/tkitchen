import { AT, HALF, ONE, PLAN, ZERO, openPlan } from "./plans-fixture.ts";
import { DatabaseSync, seedDirectory, tryRemove } from "./plans-storage.ts";
import type { MoveSeedOptions, SeedPaths } from "./plans-move-options.ts";
import {
  OTHER_PLAN,
  ROLES,
  ROLE_CHOICES,
  STEP_CHOICES,
  expectedAuth,
  isActive,
  scoped,
  tokenFindings,
} from "./plans-move-auth.ts";
import type { RunAuthOutcome, RunId, RunOutcome, RunTokenInput, WorkId, WorkRun } from "../../modules/plans/index.ts";
import { isRunId, isWorkId } from "../../modules/plans/index.ts";
import { DEFAULT_OPTIONS } from "./plans-move-options.ts";
import { SeededRandom } from "../world/rng.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";

const MAX_RUNS = 2;
const OPS_PER_SEED = 40;
const PAD = 4;

const OUTCOMES: readonly RunOutcome[] = ["clean", "concern", "failed"];
const OP_KINDS = ["enqueue", "claim", "start", "finish", "failOrphaned", "authenticate"] as const;

type MoveOpKind = (typeof OP_KINDS)[number];

type RawDb = InstanceType<typeof DatabaseSync>;
type Row = Readonly<Record<string, unknown>>;

function workId(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in sim");
  }
  return value;
}

function runId(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in sim");
  }
  return value;
}

function intValue(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  return ZERO;
}

function isEnded(run: WorkRun): boolean {
  return run.status === "finished" || run.status === "failed";
}

class MoveSeed {
  public readonly dir: string;
  private readonly seed: number;
  private readonly store: SqlitePlanStore;
  private readonly raw: RawDb;
  private readonly rng: SeededRandom;
  private readonly options: MoveSeedOptions;
  private readonly tokens = new Map<RunId, string>();
  private readonly violations: string[] = [];
  private counter = ZERO;

  public constructor(seed: number, paths: SeedPaths, options: MoveSeedOptions) {
    this.seed = seed;
    this.dir = paths.dir;
    this.options = options;
    this.store = new SqlitePlanStore(paths.dbPath);
    this.raw = new DatabaseSync(paths.dbPath);
    this.rng = new SeededRandom(seed);
  }

  public runAndClose(): readonly string[] {
    const violations = this.runOrRemove();
    this.close();
    return violations;
  }

  private runOrRemove(): readonly string[] {
    try {
      openPlan(this.store, PLAN);
      return this.runOps();
    } catch (error) {
      this.close();
      tryRemove(this.dir);
      throw error;
    }
  }

  private close(): void {
    this.raw.close();
    this.store.close();
  }

  private runOps(): readonly string[] {
    for (let opIndex = ZERO; opIndex < OPS_PER_SEED; opIndex += ONE) {
      this.options.beforeOp(opIndex);
      const kind = this.rng.pick(OP_KINDS);
      this.applyOp(kind);
      this.checkInvariants(`op ${String(opIndex)} kind ${kind}`);
    }
    return this.violations;
  }

  private applyOp(kind: MoveOpKind): void {
    const ops: Record<MoveOpKind, () => void> = {
      authenticate: () => {
        this.authenticate();
      },
      claim: () => {
        this.claim();
      },
      enqueue: () => {
        this.enqueue();
      },
      failOrphaned: () => {
        this.store.failOrphanedRuns(AT);
      },
      finish: () => {
        this.finish();
      },
      start: () => {
        this.start();
      },
    };
    ops[kind]();
  }

  private freshId(prefix: string): string {
    this.counter += ONE;
    return `${prefix}-${String(this.seed).padStart(PAD, "0")}-${String(this.counter).padStart(PAD, "0")}`;
  }

  private maybeText(text: string): string | null {
    if (this.rng.next() < HALF) {
      return text;
    }
    return null;
  }

  private enqueue(): void {
    this.store.enqueueWork({
      at: AT,
      brief: "sim brief",
      executor: null,
      id: workId(this.freshId("work")),
      planId: PLAN,
      requestedBy: "sim",
      resumeFrom: this.maybeText("old-session"),
      rev: ONE + this.rng.nextInt(MAX_RUNS),
      role: this.rng.pick(ROLES),
      stepKey: this.maybeText("alpha"),
    });
  }

  private claim(): void {
    const id = runId(this.freshId("run"));
    const token = this.freshId("token");
    const claimed = this.store.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId: id, token });
    if (claimed.kind === "claimed") {
      this.tokens.set(id, token);
      this.seedHold(claimed.work.stepKey, id);
    }
  }

  private seedHold(stepKey: string | null, id: RunId): void {
    if (stepKey === null) {
      return;
    }
    this.raw
      .prepare(
        "INSERT INTO plan_step_run (plan_id, key, status, session, review_session, pr_url, notes) VALUES (?, ?, 'in_progress', ?, NULL, NULL, NULL) ON CONFLICT(plan_id, key) DO UPDATE SET session = excluded.session, status = 'in_progress'",
      )
      .run(PLAN, stepKey, id);
  }

  private start(): void {
    const runs = this.store.listRuns(PLAN).filter((run) => run.status === "starting");
    if (runs.length > ZERO) {
      const run = this.rng.pick(runs);
      this.store.startRun(run.id, { at: AT, handle: this.freshId("pid"), sessionFile: this.freshId("sess") });
    }
  }

  private finish(): void {
    const runs = this.store.listRuns(PLAN).filter((run) => isActive(run));
    if (runs.length > ZERO) {
      const run = this.rng.pick(runs);
      this.store.finishRun({ at: AT, concern: null, outcome: this.rng.pick(OUTCOMES), runId: run.id });
    }
  }

  private authenticate(): void {
    const runs = this.store.listRuns(PLAN);
    if (runs.length > ZERO) {
      const run = this.rng.pick(runs);
      const token = this.tokens.get(run.id) ?? "missing-token";
      const scope = { role: this.rng.pick(ROLE_CHOICES), stepKey: this.rng.pick(STEP_CHOICES) };
      const input = scoped({ planId: this.pickPlan(), token }, scope);
      const answered = this.authenticateWith(input).kind;
      const expected = expectedAuth(run, input);
      if (answered !== expected) {
        this.note("authenticate", `INV-024 run ${run.id} answered ${answered}, expected ${expected}`);
      }
    }
  }

  private authenticateWith(input: RunTokenInput): RunAuthOutcome {
    return this.store.authenticateRunToken(this.options.shapeToken(input));
  }

  private pickPlan(): typeof PLAN {
    if (this.rng.next() < HALF) {
      return PLAN;
    }
    return OTHER_PLAN;
  }

  private note(label: string, detail: string): void {
    this.violations.push(`seed ${String(this.seed)} ${label}: ${detail}`);
  }

  private checkInvariants(label: string): void {
    const runs = this.store.listRuns(PLAN);
    const active = runs.filter((run) => isActive(run));
    if (active.length > MAX_RUNS) {
      this.note(label, `INV-023 active=${String(active.length)}`);
    }
    for (const run of runs) {
      this.checkRun(label, run);
    }
    this.checkBogusToken(label);
  }

  private checkRun(label: string, run: WorkRun): void {
    const token = this.tokens.get(run.id);
    if (typeof token === "string") {
      this.checkToken(label, run, token);
    }
    if (isEnded(run) && this.holdsOf(run) > ZERO) {
      this.note(label, `INV-026 ended run ${run.id} still holds a step`);
    }
  }

  private checkToken(label: string, run: WorkRun, token: string): void {
    for (const finding of tokenFindings(run, token, (input) => this.authenticateWith(input))) {
      this.note(label, finding);
    }
  }

  private checkBogusToken(label: string): void {
    const token = `bogus-${this.freshId("tok")}`;
    if (this.authenticateWith({ planId: PLAN, token }).kind === "ok") {
      this.note(label, "INV-024 bogus token accepted");
    }
  }

  private holdsOf(run: WorkRun): number {
    const rows = this.raw
      .prepare(
        "SELECT COUNT(*) AS n FROM plan_step_run WHERE plan_id = ? AND (session = ? OR review_session = ? OR (? IS NOT NULL AND (session = ? OR review_session = ?)))",
      )
      .all(PLAN, run.id, run.id, run.sessionFile, run.sessionFile, run.sessionFile);
    const counts = rows.map((row: Row) => intValue(row["n"]));
    let total = ZERO;
    for (const count of counts) {
      total += count;
    }
    return total;
  }
}

function openSeed(seed: number, options: MoveSeedOptions): MoveSeed {
  const paths = seedDirectory(seed);
  try {
    return new MoveSeed(seed, paths, options);
  } catch (error) {
    tryRemove(paths.dir);
    throw error;
  }
}

function runMoveSeed(seed: number, options: Partial<MoveSeedOptions> = {}): readonly string[] {
  const state = openSeed(seed, { ...DEFAULT_OPTIONS, ...options });
  const violations = state.runAndClose();
  if (!tryRemove(state.dir)) {
    return [...violations, `seed ${String(seed)}: temp dir was not removed`];
  }
  return violations;
}

export { runMoveSeed };
