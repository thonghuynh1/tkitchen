import type { Fakes, JudgeRouter, RunSpec, Stores } from "./board-plans-wiring-helpers.ts";
import {
  PLAN_KEY,
  buildTeardown,
  createFakes,
  hasQueuedNote,
  openStores,
  ownerLogin,
  postTk,
  seedCardOrder,
} from "./board-plans-wiring-helpers.ts";
import { buildBoardJudge, buildJudgePlans, startBoardPlanRuntime } from "../adapters.ts";
import { expect, it } from "vitest";

const fsPromises = process.getBuiltinModule("node:fs/promises");
const osMod = process.getBuiltinModule("node:os");
const paths = process.getBuiltinModule("node:path");

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const TEN = 10;
const HTTP_OK = 200;
const JUDGE_TIMEOUT_MS = 30_000;

interface Harness {
  readonly advance: () => Promise<void>;
  readonly getJudgeCalls: () => number;
  readonly hasNote: () => boolean;
  readonly launched: readonly RunSpec[];
  readonly start: () => Promise<void>;
  readonly teardown: (dir: string) => Promise<void>;
  readonly tkUrl: string;
}

type PlanRuntime = Awaited<ReturnType<typeof startBoardPlanRuntime>>;

interface RuntimeBundle {
  readonly judgeRouter: JudgeRouter;
  readonly runtime: PlanRuntime;
}

async function openRuntimeBundle(stores: Stores, fakes: Fakes): Promise<RuntimeBundle> {
  let wakeDispatcher: (() => void) | null = null;
  const judgeRouter = buildBoardJudge({
    caps: { maxParallel: ONE, maxPerHour: TEN, timeoutMs: JUDGE_TIMEOUT_MS },
    cardStore: stores.cardStore,
    cards: stores.cards,
    chat: stores.chat,
    chatStore: stores.chatStore,
    guide: "Be concise.",
    ownerLogin,
    plans: buildJudgePlans(stores.planStore, (): void => {
      if (wakeDispatcher !== null) {
        wakeDispatcher();
      }
    }),
    runner: fakes.runner,
    store: stores.kitchenStore,
  });
  const runtime = await startBoardPlanRuntime({
    cards: stores.cards,
    chat: stores.chat,
    chatStore: stores.chatStore,
    kitchenStore: stores.kitchenStore,
    launcher: fakes.launcher,
    maxRuns: TWO,
    planStore: stores.planStore,
    wakeJudge: (): void => {
      judgeRouter.notify();
    },
  });
  ({ wakeDispatcher } = runtime);
  return { judgeRouter, runtime };
}

async function startWiringHarness(dir: string): Promise<Harness> {
  const stores = openStores(dir);
  seedCardOrder(stores);
  const fakes = createFakes();
  const { judgeRouter, runtime } = await openRuntimeBundle(stores, fakes);
  return {
    advance: async (): Promise<void> => {
      await runtime.dispatcher.round();
      await runtime.planRouter.idle();
      await runtime.dispatcher.round();
    },
    getJudgeCalls: fakes.getCalls,
    hasNote: (): boolean => hasQueuedNote(stores),
    launched: fakes.launched,
    start: async (): Promise<void> => {
      await judgeRouter.start();
      await judgeRouter.idle();
      await runtime.start();
      await runtime.dispatcher.round();
    },
    teardown: buildTeardown(stores, judgeRouter, runtime.stop),
    tkUrl: runtime.tkServer.url,
  };
}

async function runPlannerWork(url: string, token: string): Promise<readonly number[]> {
  const draft = {
    body: "Plan rev 1",
    steps: [{ dependsOn: [], key: "step-one", repo: null, substeps: ["do"], title: "Step One" }],
  };
  return [
    await postTk(url, `/v1/tk/plans/${PLAN_KEY}/work/start`, {
      body: { handle: "fake-pid-1", sessionFile: "planner-session-1" },
      token,
    }),
    await postTk(url, `/v1/tk/plans/${PLAN_KEY}/plan/save`, {
      body: { baseRev: ZERO, draft, incorporates: [] },
      token,
    }),
    await postTk(url, `/v1/tk/plans/${PLAN_KEY}/work/finish`, { body: { outcome: "clean" }, token }),
  ];
}

function needSpec(launched: readonly RunSpec[], index: number): RunSpec {
  const spec = launched[index];
  if (!spec) {
    throw new Error("expected launched run");
  }
  return spec;
}

async function runWiringFlow(harness: Harness): Promise<Record<string, unknown>> {
  await harness.start();
  const planner = needSpec(harness.launched, ZERO);
  const firstPhase = { calls: harness.getJudgeCalls(), count: harness.launched.length, role: planner.role };
  const statuses = await runPlannerWork(harness.tkUrl, planner.token);
  await harness.advance();
  const verifier = needSpec(harness.launched, ONE);
  return {
    firstPhase,
    hasNote: harness.hasNote(),
    secondPhase: { calls: harness.getJudgeCalls(), count: harness.launched.length, role: verifier.role },
    statuses,
  };
}

it(
  "wires JudgeRouter outbox -> SqlitePlanStore -> Dispatcher -> loopback tkServer -> PlanRouter and tears down cleanly",
  { timeout: 15_000 },
  async (): Promise<void> => {
    expect.hasAssertions();
    const dir = await fsPromises.mkdtemp(paths.join(osMod.tmpdir(), "tkitchen-board-wiring-"));
    const harness = await startWiringHarness(dir);
    try {
      expect(harness.tkUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      await expect(runWiringFlow(harness)).resolves.toStrictEqual({
        firstPhase: { calls: ONE, count: ONE, role: "planner" },
        hasNote: true,
        secondPhase: { calls: ONE, count: TWO, role: "verifier" },
        statuses: [HTTP_OK, HTTP_OK, HTTP_OK],
      });
    } finally {
      await harness.teardown(dir);
    }
  },
);
