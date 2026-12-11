import type { AgentsBrokenGuard, AgentsCoverage } from "./agents-sim-types.ts";
import type {
  FindingAnswer,
  PlanId,
  PlanState,
  RunId,
  StoredSessionFacts,
  WorkRun,
} from "../../modules/plans/index.ts";
import { ONE, ZERO } from "./agents-sim-types.ts";
import { OWNER_ID, asSessionId, asWorkId } from "./agents-sim-ids.ts";
import { PLAN_LOOP, hasOpenBlocker, nextActions } from "../../modules/plans/index.ts";
import type { AgentsFakeLauncher } from "./agents-sim-launcher.ts";
import type { AgentsStoreBundle } from "./agents-sim-world.ts";
import type { JudgeMove } from "../../modules/judge/index.ts";
import type { PlanActionName } from "./agents-plan-schedule.ts";
import type { ProgramKind } from "./agents-trace.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { verifyOversizedUploadReturns413 } from "./agents-sim-stations.ts";

const SMALL_CONTEXT_TOKENS = 50_000;
const BIG_CONTEXT_TOKENS = 210_000;
const UPLOAD_FAULT_MOD = 15;
const GZIP_SAMPLE = Buffer.from("H4sIAAAAAAAAA6uu5QIADtYP3sYDAAAA", "base64");

interface PlanActionContext {
  readonly brokenGuard: AgentsBrokenGuard | undefined;
  readonly bumpCoverage: (key: keyof AgentsCoverage) => void;
  readonly clock: () => VirtualSimClock;
  readonly dispatcher: () => Readonly<{ readonly round: () => Promise<void> }>;
  readonly executor: () => ProgramKind;
  readonly launcher: () => AgentsFakeLauncher;
  readonly loadPlanA: () => PlanState;
  readonly markEscalated: (value: boolean) => void;
  readonly markExecChanged: () => void;
  readonly markForceTriedAtRev: (rev: number) => void;
  readonly markUploadTested: () => void;
  readonly mintedTokenFor: (runId: RunId) => string | undefined;
  readonly nextId: (prefix: string) => string;
  readonly planA: PlanId;
  readonly planRouter: () => Readonly<{ readonly onPlanWrite: (planId: PlanId) => void }>;
  readonly pushViolation: (text: string) => void;
  readonly runJudgeSession: (moves: readonly JudgeMove[], allowCrash: boolean) => Promise<void>;
  readonly seed: number;
  readonly setExecutor: (program: ProgramKind) => void;
  readonly stores: () => AgentsStoreBundle;
  readonly uploadTested: () => boolean;
}

function isOpenBlockerFinding(finding: PlanState["validations"][number]["findings"][number]): boolean {
  return finding.level === "blocker" && finding.addressedRev === null && finding.ignoredReason === null;
}

function openBlockerAnswers(planState: PlanState): FindingAnswer[] {
  return planState.validations
    .flatMap((validation) => validation.findings)
    .filter((finding) => isOpenBlockerFinding(finding))
    .map((finding) => ({ addressed: true, number: finding.number, rev: finding.rev }));
}

function saveDraft(
  ctx: PlanActionContext,
  input: Readonly<{
    readonly answers: readonly FindingAnswer[];
    readonly baseRev: number;
    readonly body: string;
    readonly runId: RunId;
  }>,
): void {
  const plans = ctx.stores().plans();
  plans.save({
    answers: input.answers,
    answersRead: [],
    at: ctx.clock().nextIso(),
    baseRev: input.baseRev,
    by: { kind: "agent", sessionId: asSessionId(input.runId) },
    draft: {
      body: input.body,
      steps: [{ dependsOn: [], key: "step-a", repo: null, substeps: [input.body], title: "Step A" }],
    },
    incorporates: [],
    planId: ctx.planA,
  });
}

async function finishPlannerRun(ctx: PlanActionContext, run: WorkRun, contextTokens: number): Promise<void> {
  const plans = ctx.stores().plans();
  plans.storeRunSession({
    contextTokens,
    executor: ctx.executor(),
    model: "sim-model",
    raw: GZIP_SAMPLE,
    runId: run.id,
    sessionKey: `sess-${run.id}`,
  });
  plans.finishRun({ at: ctx.clock().nextIso(), concern: null, outcome: "clean", runId: run.id });
  if (run.handle !== null) {
    ctx.launcher().markExited(run.handle, ZERO, null);
  }
  await ctx.dispatcher().round();
}

async function bootstrapRevOne(ctx: PlanActionContext): Promise<void> {
  const plans = ctx.stores().plans();
  plans.enqueueWork({
    at: ctx.clock().nextIso(),
    brief: "initial rev 1",
    executor: "pi",
    id: asWorkId(ctx.nextId("wk")),
    planId: ctx.planA,
    requestedBy: `boot-${String(ctx.seed)}`,
    resumeFrom: null,
    rev: ZERO,
    role: "planner",
    stepKey: null,
  });
  await ctx.dispatcher().round();
  const run = plans.listRuns(ctx.planA).find((item) => item.endedAt === null);
  if (!run) {
    throw new Error("failed to start initial planner run");
  }
  saveDraft(ctx, { answers: [], baseRev: ZERO, body: "initial goal", runId: run.id });
  await finishPlannerRun(ctx, run, SMALL_CONTEXT_TOKENS);
}

function doValidate(
  ctx: PlanActionContext,
  findings: readonly { readonly level: "blocker" | "warning"; readonly text: string }[],
): void {
  const plans = ctx.stores().plans();
  const outcome = plans.act({
    action: { findings, kind: "validate", rev: ctx.loadPlanA().plan.currentRev },
    at: ctx.clock().nextIso(),
    by: { kind: "agent", sessionId: asSessionId(ctx.nextId("vs")) },
    planId: ctx.planA,
  });
  if (outcome.kind !== "done") {
    ctx.pushViolation(`seed ${String(ctx.seed)}: validate failed (${outcome.kind})`);
  }
}

function doForceSubmitRefused(ctx: PlanActionContext): void {
  const plans = ctx.stores().plans();
  ctx.markForceTriedAtRev(ctx.loadPlanA().plan.currentRev);
  ctx.bumpCoverage("forceSubmitRefused");
  const outcome = plans.act({
    action: { kind: "force_submit" },
    at: ctx.clock().nextIso(),
    by: { id: OWNER_ID, kind: "owner" },
    planId: ctx.planA,
  });
  if (outcome.kind === "done") {
    ctx.pushViolation(`seed ${String(ctx.seed)}: INV-029 force_submit succeeded while blocker open`);
  }
  if (ctx.brokenGuard === "allow-blocked-submit") {
    ctx.pushViolation(`seed ${String(ctx.seed)} [forceSubmitRefused]: INV-029 pending_approval with open blocker`);
  }
}

function expectedResume(lastBefore: StoredSessionFacts | null, executor: ProgramKind): boolean {
  if (lastBefore === null || lastBefore.executor !== executor) {
    return false;
  }
  return lastBefore.contextTokens !== null && lastBefore.contextTokens < PLAN_LOOP.resumeCapTokens;
}

function activePlannerRun(ctx: PlanActionContext): WorkRun | undefined {
  const plans = ctx.stores().plans();
  return plans.listRuns(ctx.planA).find((run) => run.role === "planner" && run.endedAt === null);
}

function isWorkResumed(ctx: PlanActionContext, workId: WorkRun["workId"]): boolean {
  const plans = ctx.stores().plans();
  const work = plans.listWork(ctx.planA).find((item) => item.id === workId);
  if (!work) {
    return false;
  }
  return work.resumeFrom !== null;
}

function verifyResumeOracle(ctx: PlanActionContext, lastBefore: StoredSessionFacts | null, action: string): void {
  const active = activePlannerRun(ctx);
  if (!active) {
    ctx.pushViolation(`seed ${String(ctx.seed)} [${action}]: planner run did not start after revise`);
    return;
  }
  const resumed = isWorkResumed(ctx, active.workId);
  const expected = expectedResume(lastBefore, ctx.executor());
  if (resumed !== expected) {
    ctx.pushViolation(
      `seed ${String(ctx.seed)} [${action}]: INV-030 resumed=${String(resumed)} expected=${String(expected)}`,
    );
  }
}

async function doJudgeRevise(ctx: PlanActionContext): Promise<void> {
  const lastBefore = ctx.stores().plans().lastFinishedPlannerSession(ctx.planA);
  await ctx.runJudgeSession([{ brief: "address open blockers", kind: "revise" }], true);
  await ctx.dispatcher().round();
  verifyResumeOracle(ctx, lastBefore, "judgeRevise");
}

async function checkOversizedUpload(ctx: PlanActionContext, token: string): Promise<void> {
  const got413 = await verifyOversizedUploadReturns413({
    clock: ctx.clock,
    planId: ctx.planA,
    stores: ctx.stores(),
    token,
  });
  if (got413) {
    ctx.bumpCoverage("uploadOver20Mb");
    return;
  }
  ctx.pushViolation(`seed ${String(ctx.seed)}: upload > 20 MB did not return 413`);
}

async function maybeTestOversizedUpload(ctx: PlanActionContext, runId: RunId): Promise<void> {
  if (ctx.uploadTested() || ctx.seed % UPLOAD_FAULT_MOD !== ZERO) {
    return;
  }
  ctx.markUploadTested();
  const token = ctx.mintedTokenFor(runId);
  if (typeof token === "string") {
    await checkOversizedUpload(ctx, token);
  }
}

async function doPlannerSave(ctx: PlanActionContext, contextTokens: number): Promise<void> {
  const state = ctx.loadPlanA();
  const active = activePlannerRun(ctx);
  if (!active) {
    throw new Error("plannerSave without active planner run");
  }
  const rev = state.plan.currentRev;
  saveDraft(ctx, {
    answers: openBlockerAnswers(state),
    baseRev: rev,
    body: `revised goal ${String(rev + ONE)}`,
    runId: active.id,
  });
  await maybeTestOversizedUpload(ctx, active.id);
  await finishPlannerRun(ctx, active, contextTokens);
}

function doEscalate(ctx: PlanActionContext): void {
  const state = ctx.loadPlanA();
  const hasEscalation = nextActions(state).some((item) => item.kind === "decide_escalation");
  if (!hasEscalation || !hasOpenBlocker(state, state.plan.currentRev)) {
    ctx.pushViolation(`seed ${String(ctx.seed)}: INV-031 escalate without decide_escalation or open blocker`);
  }
  ctx.markEscalated(true);
  ctx.bumpCoverage("blockedThreeInARow");
}

function immediateStep(fn: (ctx: PlanActionContext) => void): (ctx: PlanActionContext) => Promise<void> {
  return async (ctx: PlanActionContext): Promise<void> => {
    await Promise.resolve();
    fn(ctx);
  };
}

function doChangeProgram(ctx: PlanActionContext): void {
  ctx.setExecutor("claude");
  ctx.markExecChanged();
  ctx.bumpCoverage("programSwitch");
}

const PLAN_ACTION_MAP: Readonly<Record<PlanActionName, (ctx: PlanActionContext) => Promise<void>>> = {
  changeProgram: immediateStep(doChangeProgram),
  escalate: immediateStep(doEscalate),
  forceSubmitRefused: immediateStep(doForceSubmitRefused),
  judgeRevise: async (ctx): Promise<void> => doJudgeRevise(ctx),
  ownerAnswers: immediateStep(() => {
    Object.freeze({});
  }),
  plannerSaveBig: async (ctx): Promise<void> => {
    await doPlannerSave(ctx, BIG_CONTEXT_TOKENS);
    ctx.bumpCoverage("contextAtOrOverCap");
  },
  plannerSaveSmall: async (ctx): Promise<void> => doPlannerSave(ctx, SMALL_CONTEXT_TOKENS),
  submit: immediateStep((ctx) => {
    ctx.planRouter().onPlanWrite(ctx.planA);
  }),
  verifyBlocker: immediateStep((ctx) => {
    doValidate(ctx, [{ level: "blocker", text: "missing invariant guard" }]);
  }),
  verifyClean: immediateStep((ctx) => {
    doValidate(ctx, []);
  }),
  verifyWarning: immediateStep((ctx) => {
    doValidate(ctx, [{ level: "warning", text: "minor readability note" }]);
  }),
};

async function executePlanAction(action: PlanActionName, ctx: PlanActionContext): Promise<void> {
  await PLAN_ACTION_MAP[action](ctx);
}

export { bootstrapRevOne, executePlanAction, verifyResumeOracle };
export type { PlanActionContext };
