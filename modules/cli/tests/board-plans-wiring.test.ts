import type { Fakes, JudgeRouter, JudgeScript, RunSpec, Stores } from "./board-plans-wiring-helpers.ts";
import {
  MEMBER_VIEWER,
  OWNER,
  OWNER_VIEWER,
  buildTeardown,
  createFakes,
  hasQueuedNote,
  openStores,
  ownerLogin,
  postPing,
  seedCardOrder,
} from "./board-plans-wiring-helpers.ts";
import { buildBoardJudge, buildJudgePlans, startBoardPlanRuntime } from "../adapters.ts";
import {
  drivePlanToSubmit,
  finishPlannerWithFailedPass,
  firstPingSeq,
  needSpec,
  planLoopScript,
  planStatusOf,
  runPlannerWork,
  waiterTexts,
} from "./board-plans-wiring-drive.ts";
import { expect, it, vi } from "vitest";
import type { PlanId } from "../../plans/index.ts";

const fsPromises = process.getBuiltinModule("node:fs/promises");
const osMod = process.getBuiltinModule("node:os");
const paths = process.getBuiltinModule("node:path");

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const TEN = 10;
const HTTP_OK = 200;
const JUDGE_TIMEOUT_MS = 30_000;

interface Harness {
  readonly advance: () => Promise<void>;
  readonly failNextMechanicalPass: () => void;
  readonly getJudgeCalls: () => number;
  readonly hasNote: () => boolean;
  readonly judgeIdle: () => Promise<void>;
  readonly judgeNotify: () => void;
  readonly launched: readonly RunSpec[];
  readonly openPlanId: () => PlanId | null;
  readonly runFinishedTriggers: () => number;
  readonly start: () => Promise<void>;
  readonly stores: Readonly<Stores>;
  readonly teardown: (dir: string) => Promise<void>;
  readonly tkUrl: string;
}

type PlanRuntime = Awaited<ReturnType<typeof startBoardPlanRuntime>>;

interface RuntimeBundle {
  readonly judgeRouter: JudgeRouter;
  readonly runtime: PlanRuntime;
}

async function openRuntimeBundle(stores: Readonly<Stores>, fakes: Readonly<Fakes>): Promise<RuntimeBundle> {
  let wakeDispatcher: (() => void) | null = null;
  const judgeRouter = buildBoardJudge({
    caps: { maxParallel: ONE, maxPerHour: TEN, timeoutMs: JUDGE_TIMEOUT_MS },
    cardStore: stores.cardStore,
    cards: stores.cards,
    chat: stores.chat,
    chatStore: stores.chatStore,
    guide: "Be concise.",
    ownerId: OWNER,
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

async function startWiringHarness(
  dir: string,
  options: { readonly script?: JudgeScript; readonly seedInitialOrder?: boolean } = {},
): Promise<Harness> {
  const stores = openStores(dir);
  if (options.seedInitialOrder !== false) {
    seedCardOrder(stores);
  }
  const fakes = createFakes(options.script);
  const { judgeRouter, runtime } = await openRuntimeBundle(stores, fakes);
  return {
    advance: async (): Promise<void> => {
      await runtime.dispatcher.round();
      await runtime.planRouter.idle();
      await runtime.dispatcher.round();
    },
    failNextMechanicalPass: (): void => {
      vi.spyOn(stores.planStore, "loadState").mockImplementationOnce(() => {
        throw new Error("kitchen database is busy");
      });
    },
    getJudgeCalls: fakes.getCalls,
    hasNote: (): boolean => hasQueuedNote(stores),
    judgeIdle: async (): Promise<void> => judgeRouter.idle(),
    judgeNotify: (): void => {
      judgeRouter.notify();
    },
    launched: fakes.launched,
    openPlanId: (): PlanId | null => {
      const open = stores.planStore.openPlanFor(stores.cardId);
      if (open === null) {
        return null;
      }
      return open.id;
    },
    runFinishedTriggers: (): number => stores.kitchenStore.listTriggers({ source: "dispatcher" }).length,
    start: async (): Promise<void> => {
      await judgeRouter.start();
      await judgeRouter.idle();
      await runtime.start();
      await runtime.dispatcher.round();
    },
    stores,
    teardown: buildTeardown(stores, judgeRouter, runtime.stop),
    tkUrl: runtime.tkServer.url,
  };
}

async function runWiringFlow(harness: Readonly<Harness>): Promise<Record<string, unknown>> {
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
interface HarnessOptions {
  readonly script?: JudgeScript;
  readonly seedInitialOrder?: boolean;
}
async function withHarness(
  options: Readonly<HarnessOptions>,
  body: (harness: Readonly<Harness>) => Promise<void>,
): Promise<void> {
  const dir = await fsPromises.mkdtemp(paths.join(osMod.tmpdir(), "tkitchen-board-wiring-"));
  const harness = await startWiringHarness(dir, options);
  try {
    await body(harness);
  } finally {
    await harness.teardown(dir);
  }
}

it(
  "wires JudgeRouter outbox -> SqlitePlanStore -> Dispatcher -> loopback tkServer -> PlanRouter and tears down cleanly",
  { timeout: 15_000 },
  async (): Promise<void> => {
    expect.hasAssertions();
    await withHarness({}, async (harness) => {
      expect(harness.tkUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      await expect(runWiringFlow(harness)).resolves.toStrictEqual({
        firstPhase: { calls: ONE, count: ONE, role: "planner" },
        hasNote: true,
        secondPhase: { calls: ONE, count: TWO, role: "verifier" },
        statuses: [HTTP_OK, HTTP_OK, HTTP_OK],
      });
    });
  },
);

it(
  "wakes the dispatcher after a worker finish even when the mechanical pass fails",
  { timeout: 15_000 },
  async (): Promise<void> => {
    expect.hasAssertions();
    await withHarness({}, async (harness) => {
      await harness.start();
      await expect(finishPlannerWithFailedPass(harness)).resolves.toStrictEqual([HTTP_OK, HTTP_OK]);
      await vi.waitFor((): void => {
        expect(harness.runFinishedTriggers()).toBe(ONE);
      });
    });
  },
);

it(
  'owner ping → plan → planner saves rev 1 and adds question 1 → finish → owner answers in chat → judge answer (answered by the owner) + revise → planner saves rev 2 with answersRead [{ number: 1, answer: "<chat answer>" }] and incorporates [1] → verify ready → submit',
  { timeout: 20_000 },
  async (): Promise<void> => {
    expect.hasAssertions();
    const answerText = "Use SQLite";
    await withHarness({ script: planLoopScript(answerText, null), seedInitialOrder: false }, async (harness) => {
      expect(harness.openPlanId()).toBeNull();
      postPing(harness.stores, OWNER_VIEWER, "@waiter plan adding search");
      await harness.start();
      const planId = await drivePlanToSubmit(harness, ZERO, answerText);
      const state = harness.stores.planStore.loadState(planId);
      expect(state).toMatchObject({
        plan: { currentRev: TWO, status: "pending_approval" },
        questions: [{ answer: answerText, answeredBy: OWNER, incorporatedIn: TWO, number: ONE }],
      });
    });
  },
);

it(
  "plan pending approval → owner `@waiter replan …` → old plan closed, new plan opened, fresh planner (no resumeFrom) → question → answer → rev 2 → verify → second Submit",
  { timeout: 20_000 },
  async (): Promise<void> => {
    expect.hasAssertions();
    const answer1 = "Use SQLite";
    const answer2 = "Use Postgres";
    await withHarness({ script: planLoopScript(answer1, answer2), seedInitialOrder: false }, async (harness) => {
      postPing(harness.stores, OWNER_VIEWER, "@waiter plan initial version");
      await harness.start();
      const firstPlanId = await drivePlanToSubmit(harness, ZERO, answer1);
      postPing(harness.stores, OWNER_VIEWER, "@waiter replan with a different approach");
      harness.judgeNotify();
      await harness.judgeIdle();
      await harness.advance();
      const secondPlanId = await drivePlanToSubmit(harness, THREE, answer2);
      expect([
        secondPlanId === firstPlanId,
        planStatusOf(harness.stores.planStore.load(firstPlanId)),
        planStatusOf(harness.stores.planStore.load(secondPlanId)),
        harness.openPlanId(),
      ]).toStrictEqual([false, "closed", "pending_approval", secondPlanId]);
    });
  },
);

it("member change request → escalate, no plan row", { timeout: 15_000 }, async (): Promise<void> => {
  expect.hasAssertions();
  await withHarness(
    {
      script: (input) => [
        { kind: "escalate", reason: "member asks to open a plan for adding dark mode", to: firstPingSeq(input) },
      ],
      seedInitialOrder: false,
    },
    async (harness) => {
      postPing(harness.stores, MEMBER_VIEWER, "@waiter plan adding dark mode");
      await harness.start();
      const texts = waiterTexts(harness.stores.chatStore.listEntriesAfter(harness.stores.cardId, ZERO));
      expect([harness.openPlanId(), harness.launched, texts.length]).toStrictEqual([null, [], ONE]);
      expect(texts[ZERO]).toContain("member asks to open a plan");
    },
  );
});

it("plain question → reply only", { timeout: 15_000 }, async (): Promise<void> => {
  expect.hasAssertions();
  await withHarness(
    {
      script: (input) => [{ kind: "reply", text: "The board runs on port 3000.", to: firstPingSeq(input) }],
      seedInitialOrder: false,
    },
    async (harness) => {
      postPing(harness.stores, OWNER_VIEWER, "@waiter what port does the board use?");
      await harness.start();
      expect([
        harness.openPlanId(),
        harness.launched,
        waiterTexts(harness.stores.chatStore.listEntriesAfter(harness.stores.cardId, ZERO)),
      ]).toStrictEqual([null, [], ["The board runs on port 3000."]]);
    },
  );
});
