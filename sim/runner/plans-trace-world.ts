import type { Actor, PlanAction, PlanDraft, PlanLifecycle, StepAction } from "../../modules/plans/index.ts";
import { OWNER, ROUTER, cardId, planId, sessionId } from "./plans-oracle.ts";
import { lifecycleFromDb, traceProjection } from "./plans-db.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import { readAnswers } from "../../modules/plans/index.ts";

const { mkdtempSync: createDirectory, rmSync: removeDirectory } = process.getBuiltinModule("node:fs");
const path = process.getBuiltinModule("node:path");
const os = process.getBuiltinModule("node:os");
const AT = "2026-12-05T00:00:00.000Z";
const CARD = cardId("card-plans-trace-1");
const PLAN = planId("plan-trace-0001");
const ZERO = 0;
const ONE = 1;
const CLEANUP_RETRIES = 10;
const CLEANUP_DELAY_MS = 100;
const LETTER_A = "A";
const LETTER_B = "B";
const SESSIONS = { [LETTER_A]: "tracesessionaaaa01", [LETTER_B]: "tracesessionbbbb01" };
const STEP_ZERO = { dependsOn: [], key: "s0", repo: null, substeps: [], title: "Step s0" };
const FULL: PlanDraft = {
  body: "Full",
  steps: [STEP_ZERO, { dependsOn: ["s0"], key: "s1", repo: null, substeps: [], title: "Step s1" }],
};
const SHORT: PlanDraft = { body: "Short", steps: [STEP_ZERO] };
const CONTENTS = { full: FULL, short: SHORT };
type Letter = keyof typeof SESSIONS;
type SaveFacts = Readonly<{ content: keyof typeof CONTENTS; letter: Letter }>;
type StepCommand = Readonly<{ action: StepAction; by: Actor; stale?: boolean }>;
type ModelPlan = ReturnType<typeof traceProjection>["plan"];
type TraceStep = Readonly<{
  action: string | null;
  state: Readonly<{
    fresh: Readonly<Record<string, boolean>>;
    plans: readonly ModelPlan[];
    saveTouchedRuns: boolean;
    seenRev: Readonly<Record<Letter, number>>;
    selfReview: boolean;
    selfVerify: boolean;
    staleSave: boolean;
    staleStep: boolean;
  }>;
}>;

function judge(letter: Letter): Actor {
  return { kind: "judge", sessionId: sessionId(SESSIONS[letter]) };
}
function agent(letter: Letter): Actor {
  return { kind: "agent", sessionId: sessionId(SESSIONS[letter]) };
}
function nextVersion(version: number, stale: boolean): number {
  if (stale) {
    return version - ONE;
  }
  return version;
}

class TraceWorld {
  public readonly trace: TraceStep[] = [];
  private readonly dir = createDirectory(path.join(os.tmpdir(), "tkitchen-plans-trace-"));
  private readonly dbPath = path.join(this.dir, "kitchen.db");
  private readonly store = new SqlitePlanStore(this.dbPath);
  private readonly fresh: Record<string, boolean> = { s0: false, s1: false };
  private readonly seenRev: Record<Letter, number>;
  private readonly flags = {
    saveTouchedRuns: false,
    selfReview: false,
    selfVerify: false,
    staleSave: false,
    staleStep: false,
  };
  public constructor(rev: number) {
    this.seenRev = { [LETTER_A]: rev, [LETTER_B]: rev };
  }
  public close(): void {
    this.store.close();
    removeDirectory(this.dir, {
      force: true,
      maxRetries: CLEANUP_RETRIES,
      recursive: true,
      retryDelay: CLEANUP_DELAY_MS,
    });
  }
  private snapshot(): PlanLifecycle | null {
    return lifecycleFromDb(this.dbPath, this.store.load(PLAN));
  }
  private need(): PlanLifecycle {
    const state = this.snapshot();
    if (state === null) {
      throw new Error("the plan is not open");
    }
    return state;
  }
  private project(): ReturnType<typeof traceProjection> | null {
    const state = this.snapshot();
    if (state === null) {
      return null;
    }
    return traceProjection(this.dbPath, state, SESSIONS);
  }
  public plan(): ModelPlan | null {
    return (this.project() ?? { plan: null }).plan;
  }
  public seen(letter: Letter): number {
    return this.seenRev[letter];
  }
  public setSeen(letter: Letter, rev: number): void {
    this.seenRev[letter] = rev;
  }
  public isFresh(key: string): boolean {
    return this.fresh[key] === true;
  }
  public peek(key: string): void {
    this.fresh[key] = true;
  }
  public emit(action: string | null): void {
    const projected = this.project();
    const plans: ModelPlan[] = [];
    if (projected) {
      this.flags.selfReview ||= projected.selfReview;
      this.flags.selfVerify ||= projected.selfVerify;
      plans.push(projected.plan);
    }
    this.trace.push({ action, state: this.traceState(plans) });
  }
  private traceState(plans: readonly ModelPlan[]): TraceStep["state"] {
    return {
      fresh: { ...this.fresh },
      plans,
      saveTouchedRuns: this.flags.saveTouchedRuns,
      seenRev: { ...this.seenRev },
      selfReview: this.flags.selfReview,
      selfVerify: this.flags.selfVerify,
      staleSave: this.flags.staleSave,
      staleStep: this.flags.staleStep,
    };
  }
  public open(): void {
    this.store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  }
  public act(action: PlanAction, by: Actor): void {
    this.store.act({ action, at: AT, by, planId: PLAN });
  }
  public step(key: string, { action, by, stale = false }: StepCommand): void {
    const run = this.need().stepRuns.find((item) => item.key === key);
    if (!run) {
      throw new Error(`no run for ${key}`);
    }
    const expectedVersion = nextVersion(run.version, stale);
    const outcome = this.store.stepAct({ action, at: AT, by, expectedVersion, key, planId: PLAN });
    if (outcome.kind === "done") {
      this.flags.staleStep ||= stale;
      this.fresh[key] = false;
    }
  }
  public seed(): void {
    this.open();
    this.store.save({ at: AT, baseRev: ZERO, by: judge(LETTER_A), draft: FULL, incorporates: [], planId: PLAN });
    this.act({ concerns: "", kind: "validate", rev: ONE, verdict: "ready" }, agent(LETTER_B));
    this.act({ kind: "submit" }, ROUTER);
    this.act({ kind: "approve", rev: ONE }, OWNER);
    this.act({ kind: "hand_over", rev: ONE }, OWNER);
  }
  public save({ content, letter }: SaveFacts): void {
    const before = this.need();
    const answered = before.questions.filter((question) => question.answer !== null).map((question) => question.number);
    const base = this.seen(letter);
    const outcome = this.store.save({
      answersRead: readAnswers(before.questions),
      at: AT,
      baseRev: base,
      by: judge(letter),
      draft: CONTENTS[content],
      incorporates: answered,
      planId: PLAN,
    });
    if (outcome.kind === "created" || outcome.kind === "unchanged") {
      this.setSeen(letter, outcome.rev);
    }
    this.checkSave(before, { base, created: outcome.kind === "created" });
  }
  private checkSave(
    before: ReturnType<TraceWorld["need"]>,
    { base, created }: Readonly<{ base: number; created: boolean }>,
  ): void {
    if (created && base !== before.plan.currentRev) {
      this.flags.staleSave = true;
    }
    const after = this.need();
    if (!before.stepRuns.every((run) => after.stepRuns.some((item) => JSON.stringify(item) === JSON.stringify(run)))) {
      this.flags.saveTouchedRuns = true;
    }
  }
}

export type { Letter, ModelPlan, StepCommand, TraceStep };
export { LETTER_A, LETTER_B, TraceWorld, agent, judge };
