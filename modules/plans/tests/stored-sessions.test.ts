import { AT, CARD, FIRST_NUMBER, OWNER, PLAN } from "./sqlite-plan-store-fixture.ts";
import type { RunId, WorkId } from "../index.ts";
import { expect, it } from "vitest";
import { isRunId, isWorkId } from "../index.ts";
import { plainRow, withPlanStore } from "./sqlite-plan-store-sandbox.ts";
import type { Sandbox } from "./sqlite-plan-store-sandbox.ts";

const MAX_RUNS = 3;
const CONTEXT_TOKENS = 12_345;
const LATE_TOKENS = 100;
const TOKEN = "planner-session-token-0001";
const SAMPLE_JSONL = '{"type":"session","version":3,"id":"sess-abc"}\n';

async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipText(bytes: Readonly<Uint8Array>): Promise<string> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

function runId(raw: string): RunId {
  if (!isRunId(raw)) {
    throw new Error(`bad run id: ${raw}`);
  }
  return raw;
}

function workId(raw: string): WorkId {
  if (!isWorkId(raw)) {
    throw new Error(`bad work id: ${raw}`);
  }
  return raw;
}

function requireBytes(value: Readonly<Uint8Array> | null): Uint8Array {
  if (value === null) {
    throw new Error("expected stored session bytes");
  }
  return new Uint8Array(value);
}

function seedClaimedPlanner(sandbox: Readonly<Sandbox>): {
  readonly plannerRun: RunId;
  readonly store: ReturnType<Sandbox["openPlans"]>;
} {
  const store = sandbox.openPlans();
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  store.enqueueWork({
    at: AT,
    brief: null,
    executor: null,
    id: workId("work-session-01"),
    planId: PLAN,
    requestedBy: "judge-session-1",
    resumeFrom: null,
    rev: FIRST_NUMBER,
    role: "planner",
    stepKey: null,
  });
  const plannerRun = runId("runsession000001");
  store.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId: plannerRun, token: TOKEN });
  return { plannerRun, store };
}

async function runSessionLifecycle(sandbox: Readonly<Sandbox>): Promise<Readonly<Record<string, unknown>>> {
  const { plannerRun, store } = seedClaimedPlanner(sandbox);
  const compressed = await gzipText(SAMPLE_JSONL);
  const stored = store.storeRunSession({
    contextTokens: CONTEXT_TOKENS,
    executor: "pi",
    model: "anthropic/claude-sonnet-4-5",
    raw: compressed,
    runId: plannerRun,
    sessionKey: "sess-abc",
  });
  const beforeFinish = store.lastFinishedPlannerSession(PLAN);
  store.finishRun({ at: AT, concern: null, outcome: "clean", runId: plannerRun });
  const lateStore = store.storeRunSession({
    contextTokens: LATE_TOKENS,
    executor: "pi",
    model: "other/model",
    raw: compressed,
    runId: plannerRun,
    sessionKey: "sess-late",
  });
  return {
    afterFinish: store.lastFinishedPlannerSession(PLAN),
    authKind: store.authenticateRunToken({ planId: PLAN, token: TOKEN }).kind,
    beforeFinish,
    decoded: await gunzipText(requireBytes(store.readRunSession(plannerRun))),
    lateStore,
    rows: sandbox
      .rows("SELECT id, session_id, executor, model, context_tokens FROM plan_run")
      .map((row) => plainRow(row)),
    stored,
  };
}

it("stores gzip and facts on the authenticated run", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore(async (sandbox) => {
    const plannerRun = runId("runsession000001");
    await expect(runSessionLifecycle(sandbox)).resolves.toStrictEqual({
      afterFinish: {
        contextTokens: CONTEXT_TOKENS,
        executor: "pi",
        model: "anthropic/claude-sonnet-4-5",
        runId: plannerRun,
        sessionKey: "sess-abc",
      },
      authKind: "unauthorized",
      beforeFinish: null,
      decoded: SAMPLE_JSONL,
      lateStore: false,
      rows: [
        {
          context_tokens: CONTEXT_TOKENS,
          executor: "pi",
          id: plannerRun,
          model: "anthropic/claude-sonnet-4-5",
          session_id: "sess-abc",
        },
      ],
      stored: true,
    });
  });
});

it("resume_from on verifier still refused", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withPlanStore((sandbox) => {
    const store = sandbox.openPlans();
    store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
    const verifier = store.enqueueWork({
      at: AT,
      brief: null,
      executor: null,
      id: workId("work-verifier-resume"),
      planId: PLAN,
      requestedBy: "judge-session-2",
      resumeFrom: "runsession000001",
      rev: FIRST_NUMBER,
      role: "verifier",
      stepKey: null,
    });
    expect([verifier, store.listWork(PLAN)]).toStrictEqual([
      { kind: "refused", reason: "resume_from is not allowed for verifier or reviewer work" },
      [],
    ]);
  });
});
