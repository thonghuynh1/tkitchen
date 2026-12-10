import { PLAN_LOOP, isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { PlanId, RunId, WorkId } from "../../plans/index.ts";
import { chooseResume, replayPlanMoves, resolveResumeCap } from "../index.ts";
import { expect, it } from "vitest";
import type { JudgePlans } from "../index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-10T00:00:00.000Z";
const MAX_RUNS = 3;
const ZERO = 0;
const FIRST_REV = 1;
const UNDER_CAP_TOKENS = 199_999;
const AT_CAP_TOKENS = 200_000;
const SMALL_CAP = 1;
const SMALL_TOKENS = 12_000;

async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function branded<Value extends string>(guard: (text: string) => text is Value, text: string): Value {
  if (!guard(text)) {
    throw new Error(`bad id: ${text}`);
  }
  return text;
}

const CARD = branded(isCardId, "card-resume-01");
const PLAN: PlanId = branded(isPlanId, "plan-resume-01");
const RUN_1: RunId = branded(isRunId, "runplanner000001");
const WORK_1: WorkId = branded(isWorkId, "work-planner-01");

interface SeedSession {
  readonly contextTokens: number;
  readonly executor: string;
  readonly model: string;
  readonly sessionKey: string;
}

interface ReviseRunOptions {
  readonly capEnv?: string;
  readonly runnerProgram?: string;
  readonly seedSession?: SeedSession;
}

async function seedPlannerRun(store: Readonly<SqlitePlanStore>, seedSession: SeedSession | undefined): Promise<void> {
  const owner = { id: userIdFromGithub(FIRST_REV), kind: "owner" as const };
  store.open({ at: AT, by: owner, cardId: CARD, id: PLAN, repo: null });
  store.save({
    at: AT,
    baseRev: ZERO,
    by: owner,
    draft: { body: "v1", steps: [{ dependsOn: [], key: "a", repo: null, substeps: [], title: "A" }] },
    incorporates: [],
    planId: PLAN,
  });
  store.enqueueWork({
    at: AT,
    brief: null,
    executor: null,
    id: WORK_1,
    planId: PLAN,
    requestedBy: "judge-init",
    resumeFrom: null,
    rev: FIRST_REV,
    role: "planner",
    stepKey: null,
  });
  store.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId: RUN_1, token: "tok-planner-01" });
  if (seedSession) {
    store.storeRunSession({
      contextTokens: seedSession.contextTokens,
      executor: seedSession.executor,
      model: seedSession.model,
      raw: await gzipText('{"type":"session","id":"sess-1"}\n'),
      runId: RUN_1,
      sessionKey: seedSession.sessionKey,
    });
  }
  store.finishRun({ at: AT, concern: null, outcome: "clean", runId: RUN_1 });
}

function buildPlansAdapter(store: Readonly<SqlitePlanStore>, options: ReviseRunOptions): JudgePlans {
  return {
    act: (input) => store.act(input),
    enqueueWork: (input) => store.enqueueWork(input),
    lastFinishedPlannerSession: (planId) => store.lastFinishedPlannerSession(planId),
    loadState: (planId) => store.loadState(planId),
    loadStateForCard: (card) => {
      if (card === CARD) {
        return store.loadState(PLAN);
      }
      return null;
    },
    open: (input) => store.open(input),
    resumeCapTokens: resolveResumeCap(options.capEnv),
    runnerProgram: options.runnerProgram ?? "pi",
  };
}

async function runReviseWithSqlite(options: ReviseRunOptions): Promise<string | null> {
  const store = new SqlitePlanStore(":memory:");
  try {
    await seedPlannerRun(store, options.seedSession);
    replayPlanMoves({
      at: AT,
      cardKey: CARD,
      moves: [{ brief: "Address feedback", kind: "revise" }],
      planId: PLAN,
      plans: buildPlansAdapter(store, options),
      sessionKey: "judge-revise-01",
    });
    const revised = store.listWork(PLAN).find((work) => work.requestedBy === "judge-revise-01") ?? null;
    if (revised === null) {
      throw new Error("revise work row was not queued");
    }
    return revised.resumeFrom;
  } finally {
    store.close();
  }
}

it("same program under cap → last run", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(
    { contextTokens: UNDER_CAP_TOKENS, executor: "pi", model: "anthropic/sonnet", runId: RUN_1, sessionKey: "sess-1" },
    "pi",
    PLAN_LOOP.resumeCapTokens,
  );
  const wired = await runReviseWithSqlite({
    seedSession: { contextTokens: UNDER_CAP_TOKENS, executor: "pi", model: "anthropic/sonnet", sessionKey: "sess-1" },
  });
  expect([direct, wired]).toStrictEqual([RUN_1, RUN_1]);
});

it("other program → null", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(
    { contextTokens: SMALL_TOKENS, executor: "claude", model: "anthropic/sonnet", runId: RUN_1, sessionKey: "sess-1" },
    "pi",
    PLAN_LOOP.resumeCapTokens,
  );
  const wired = await runReviseWithSqlite({
    runnerProgram: "pi",
    seedSession: { contextTokens: SMALL_TOKENS, executor: "claude", model: "anthropic/sonnet", sessionKey: "sess-1" },
  });
  expect([direct, wired]).toStrictEqual([null, null]);
});

it("context 200000 → null", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(
    { contextTokens: AT_CAP_TOKENS, executor: "pi", model: "anthropic/sonnet", runId: RUN_1, sessionKey: "sess-1" },
    "pi",
    PLAN_LOOP.resumeCapTokens,
  );
  const wired = await runReviseWithSqlite({
    seedSession: { contextTokens: AT_CAP_TOKENS, executor: "pi", model: "anthropic/sonnet", sessionKey: "sess-1" },
  });
  expect([direct, wired]).toStrictEqual([null, null]);
});

it("nothing stored → null", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(null, "pi", PLAN_LOOP.resumeCapTokens);
  const wired = await runReviseWithSqlite({});
  expect([direct, wired]).toStrictEqual([null, null]);
});

it("model differs, same program → last run", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(
    { contextTokens: SMALL_TOKENS, executor: "pi", model: "openai-codex/gpt-5", runId: RUN_1, sessionKey: "sess-1" },
    "pi",
    PLAN_LOOP.resumeCapTokens,
  );
  const wired = await runReviseWithSqlite({
    seedSession: { contextTokens: SMALL_TOKENS, executor: "pi", model: "openai-codex/gpt-5", sessionKey: "sess-1" },
  });
  expect([direct, wired]).toStrictEqual([RUN_1, RUN_1]);
});

it("cap 1 → null", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const direct = chooseResume(
    { contextTokens: SMALL_CAP, executor: "pi", model: "anthropic/sonnet", runId: RUN_1, sessionKey: "sess-1" },
    "pi",
    SMALL_CAP,
  );
  const wired = await runReviseWithSqlite({
    capEnv: String(SMALL_CAP),
    seedSession: { contextTokens: SMALL_CAP, executor: "pi", model: "anthropic/sonnet", sessionKey: "sess-1" },
  });
  expect([direct, wired]).toStrictEqual([null, null]);
});

it("`TKITCHEN_RESUME_CAP_TOKENS=500000` is ignored (cap stays 200000)", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const cap = resolveResumeCap("500000");
  const wired = await runReviseWithSqlite({
    capEnv: "500000",
    seedSession: { contextTokens: AT_CAP_TOKENS, executor: "pi", model: "anthropic/sonnet", sessionKey: "sess-1" },
  });
  expect([cap, wired]).toStrictEqual([AT_CAP_TOKENS, null]);
});
