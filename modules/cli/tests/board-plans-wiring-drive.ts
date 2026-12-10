import { OWNER_VIEWER, postPing, postTk } from "./board-plans-wiring-helpers.ts";
import type { ReadonlyJudgeInput, RunSpec, Stores } from "./board-plans-wiring-helpers.ts";
import type { JudgeMove } from "../../judge/index.ts";
import type { PlanId } from "../../plans/index.ts";
import type { UserId } from "../../identities/index.ts";

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const HTTP_OK = 200;

interface DriveHarness {
  readonly advance: () => Promise<void>;
  readonly judgeIdle: () => Promise<void>;
  readonly judgeNotify: () => void;
  readonly launched: readonly RunSpec[];
  readonly stores: Readonly<Stores>;
  readonly tkUrl: string;
}

function needSpec(launched: readonly RunSpec[], index: number): RunSpec {
  const spec = launched[index];
  if (!spec) {
    throw new Error(`expected launched run at index ${String(index)}`);
  }
  return spec;
}

function assertStatus(status: number, label: string): void {
  if (status !== HTTP_OK) {
    throw new Error(`${label} failed with status ${String(status)}`);
  }
}

async function postFirstRev(url: string, planId: PlanId, token: string): Promise<void> {
  const draft1 = {
    body: "Plan rev 1",
    steps: [{ dependsOn: [], key: "step-one", repo: null, substeps: ["do"], title: "Step One" }],
  };
  assertStatus(await postTk(url, `/v1/tk/plans/${planId}/work/start`, { body: {}, token }), "start1");
  assertStatus(
    await postTk(url, `/v1/tk/plans/${planId}/question/add`, {
      body: { options: ["SQLite", "Postgres"], text: "Which database?" },
      token,
    }),
    "question1",
  );
  assertStatus(
    await postTk(url, `/v1/tk/plans/${planId}/plan/save`, {
      body: { baseRev: ZERO, draft: draft1, incorporates: [] },
      token,
    }),
    "save1",
  );
  assertStatus(await postTk(url, `/v1/tk/plans/${planId}/work/finish`, { body: {}, token }), "finish1");
}

async function runFirstPlanner(harness: Readonly<DriveHarness>, startIndex: number): Promise<PlanId> {
  const planner1 = needSpec(harness.launched, startIndex);
  if (planner1.role !== "planner" || planner1.resumeFrom !== null) {
    throw new Error(`unexpected first planner: ${planner1.role}`);
  }
  await postFirstRev(harness.tkUrl, planner1.planId, planner1.token);
  await harness.advance();
  await harness.judgeIdle();
  return planner1.planId;
}

async function runSecondPlanner(
  harness: Readonly<DriveHarness>,
  input: { readonly answerText: string; readonly planId: PlanId; readonly startIndex: number },
): Promise<void> {
  const planner2 = needSpec(harness.launched, input.startIndex + ONE);
  if (planner2.role !== "planner" || planner2.planId !== input.planId) {
    throw new Error(`unexpected second planner: ${planner2.role}`);
  }
  const { planId, token } = planner2;
  const draft2 = {
    body: `Plan rev 2 using ${input.answerText}`,
    steps: [{ dependsOn: [], key: "step-one", repo: null, substeps: ["do"], title: "Step One" }],
  };
  assertStatus(await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/work/start`, { body: {}, token }), "start2");
  assertStatus(
    await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/plan/save`, {
      body: {
        answersRead: [{ answer: input.answerText, number: ONE }],
        baseRev: ONE,
        draft: draft2,
        incorporates: [ONE],
      },
      token,
    }),
    "save2",
  );
  assertStatus(await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/work/finish`, { body: {}, token }), "finish2");
  await harness.advance();
}

async function runVerifier(harness: Readonly<DriveHarness>, planId: PlanId, startIndex: number): Promise<void> {
  const verifier = needSpec(harness.launched, startIndex + TWO);
  if (verifier.role !== "verifier" || verifier.planId !== planId) {
    throw new Error(`unexpected verifier: ${verifier.role}`);
  }
  const { token } = verifier;
  assertStatus(await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/work/start`, { body: {}, token }), "vstart");
  assertStatus(
    await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/step/validate`, {
      body: { concerns: "", rev: TWO, verdict: "ready" },
      token,
    }),
    "validate",
  );
  assertStatus(await postTk(harness.tkUrl, `/v1/tk/plans/${planId}/work/finish`, { body: {}, token }), "vfinish");
  await harness.advance();
}

async function drivePlanToSubmit(
  harness: Readonly<DriveHarness>,
  startIndex: number,
  answerText: string,
): Promise<PlanId> {
  const planId = await runFirstPlanner(harness, startIndex);
  postPing(harness.stores, OWNER_VIEWER, `@waiter ${answerText}`);
  harness.judgeNotify();
  await harness.judgeIdle();
  await harness.advance();
  await runSecondPlanner(harness, { answerText, planId, startIndex });
  await runVerifier(harness, planId, startIndex);
  return planId;
}

function firstPingSeq(input: ReadonlyJudgeInput): number {
  const [seq] = input.pingSeqs;
  if (typeof seq !== "number") {
    throw new TypeError("expected a ping seq");
  }
  return seq;
}

function answerForPrompt(prompt: string, primary: string, secondary: string | null): string {
  if (secondary !== null && prompt.includes(secondary)) {
    return secondary;
  }
  return primary;
}

function planLoopScript(
  primaryAnswer: string,
  replanAnswer: string | null,
): (input: ReadonlyJudgeInput) => readonly JudgeMove[] {
  return (input: ReadonlyJudgeInput): readonly JudgeMove[] => {
    if (input.pingSeqs.length === ZERO) {
      return [{ kind: "reply", text: "Waiting on owner answer.", to: ZERO }];
    }
    const seq = firstPingSeq(input);
    const planState = input.planState ?? null;
    if (planState === null) {
      return [
        { kind: "reply", text: "Opening a plan.", to: seq },
        { brief: "Plan the change", kind: "plan", to: seq },
      ];
    }
    if (planState.plan.status === "pending_approval") {
      return [
        { kind: "reply", text: "Closing old plan and opening a new one.", to: seq },
        { brief: "Fresh plan after replan", kind: "replan", to: seq },
      ];
    }
    return [
      { kind: "reply", text: "Recorded answer and queued revise.", to: seq },
      { answer: answerForPrompt(input.prompt, primaryAnswer, replanAnswer), kind: "answer", number: ONE, to: seq },
      { brief: "Revise with answer", kind: "revise" },
    ];
  };
}

function waiterTexts(
  entries: readonly { readonly authorId: UserId | "waiter"; readonly text: string }[],
): readonly string[] {
  return entries.filter((entry) => entry.authorId === "waiter").map((entry) => entry.text);
}

function planStatusOf(plan: Readonly<{ status: string }> | null): string | null {
  if (plan === null) {
    return null;
  }
  return plan.status;
}

async function runPlannerWork(url: string, planId: PlanId, token: string): Promise<readonly number[]> {
  const draft = {
    body: "Plan rev 1",
    steps: [{ dependsOn: [], key: "step-one", repo: null, substeps: ["do"], title: "Step One" }],
  };
  const start = await postTk(url, `/v1/tk/plans/${planId}/work/start`, { body: {}, token });
  const save = await postTk(url, `/v1/tk/plans/${planId}/plan/save`, {
    body: { baseRev: ZERO, draft, incorporates: [] },
    token,
  });
  const finish = await postTk(url, `/v1/tk/plans/${planId}/work/finish`, { body: { outcome: "clean" }, token });
  return [start, save, finish];
}

async function finishPlannerWithFailedPass(
  harness: Readonly<{
    readonly failNextMechanicalPass: () => void;
    readonly launched: readonly RunSpec[];
    readonly tkUrl: string;
  }>,
): Promise<readonly number[]> {
  const planner = needSpec(harness.launched, ZERO);
  const started = await postTk(harness.tkUrl, `/v1/tk/plans/${planner.planId}/work/start`, {
    body: {},
    token: planner.token,
  });
  harness.failNextMechanicalPass();
  const finished = await postTk(harness.tkUrl, `/v1/tk/plans/${planner.planId}/work/finish`, {
    body: { outcome: "clean" },
    token: planner.token,
  });
  return [started, finished];
}

async function runWiringFlow(
  harness: Readonly<{
    readonly advance: () => Promise<void>;
    readonly getJudgeCalls: () => number;
    readonly hasNote: () => boolean;
    readonly launched: readonly RunSpec[];
    readonly start: () => Promise<void>;
    readonly tkUrl: string;
  }>,
): Promise<Record<string, unknown>> {
  await harness.start();
  const planner = needSpec(harness.launched, ZERO);
  const firstPhase = { calls: harness.getJudgeCalls(), count: harness.launched.length, role: planner.role };
  const statuses = await runPlannerWork(harness.tkUrl, planner.planId, planner.token);
  await harness.advance();
  const verifier = needSpec(harness.launched, ONE);
  return {
    firstPhase,
    hasNote: harness.hasNote(),
    secondPhase: { calls: harness.getJudgeCalls(), count: harness.launched.length, role: verifier.role },
    statuses,
  };
}

export {
  drivePlanToSubmit,
  finishPlannerWithFailedPass,
  firstPingSeq,
  needSpec,
  planLoopScript,
  planStatusOf,
  runPlannerWork,
  runWiringFlow,
  waiterTexts,
};
