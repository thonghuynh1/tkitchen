import type { JudgeInput, JudgeOutcome, JudgePlans, JudgeRunner } from "../index.ts";
import { T0, closeWorld, makeWorld, postPing } from "./router-world.ts";
import type { PlanId } from "../../plans/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const ZERO = 0;
const ONE = 1;
const TEN = 10;
const CONTEXT_WINDOW = 100_000;

function requirePlanId(raw: string): PlanId {
  if (!isPlanId(raw)) {
    throw new TypeError(`bad plan id: ${raw}`);
  }
  return raw;
}

function plansPortFor(store: Readonly<SqlitePlanStore>): JudgePlans {
  return {
    act: (input) => store.act(input),
    enqueueWork: (input) => store.enqueueWork(input),
    loadState: (planId) => store.loadState(planId),
    loadStateForCard: (cardKey) => {
      if (!isCardId(cardKey)) {
        return null;
      }
      const open = store.openPlanFor(cardKey);
      if (open === null) {
        return null;
      }
      return store.loadState(open.id);
    },
    open: (input) => store.open(input),
  };
}

interface HeldPlanRunner {
  readonly checkDecide: () => boolean;
  readonly release: () => void;
  readonly runner: JudgeRunner;
  readonly started: Promise<boolean>;
}

function makeHeldPlanRunner(): HeldPlanRunner {
  const started = Promise.withResolvers<boolean>();
  const held = Promise.withResolvers<boolean>();
  let activeInput: Readonly<{ readonly chatTools: JudgeInput["chatTools"] }> | null = null;
  const runner: JudgeRunner = {
    check: async () => {
      await Promise.resolve();
      return { contextWindow: CONTEXT_WINDOW, model: "scripted", ready: true };
    },
    run: async (
      input: Readonly<{ readonly chatTools: JudgeInput["chatTools"]; readonly pingSeqs: readonly number[] }>,
    ): Promise<JudgeOutcome> => {
      activeInput = input;
      started.resolve(true);
      await held.promise;
      const pingSeq = input.pingSeqs.at(ZERO) ?? ONE;
      return {
        moves: [{ kind: "reply", text: "opening plan work", to: pingSeq }, { kind: "plan" }],
        ok: true,
        sessionFile: "session.jsonl",
        summary: null,
        tokens: TEN,
      };
    },
  };
  return {
    checkDecide: (): boolean => activeInput !== null && activeInput.chatTools.checkDecide() !== null,
    release: (): void => {
      held.resolve(true);
    },
    runner,
    started: started.promise,
  };
}

interface ReplacementPlanOutcome {
  readonly checkDecideRefused: boolean;
  readonly planBWorkCount: number;
  readonly waiterCount: number;
}

function replacePlan(
  store: Readonly<SqlitePlanStore>,
  cardId: ReturnType<typeof makeWorld>["cardId"],
): {
  readonly planA: PlanId;
  readonly planB: PlanId;
  readonly swap: () => void;
} {
  const planA = requirePlanId("plan-judge-gate-a");
  const planB = requirePlanId("plan-judge-gate-b");
  const owner = { id: userIdFromGithub(ONE), kind: "owner" as const };
  store.open({ at: T0, by: owner, cardId, id: planA, repo: null });
  return {
    planA,
    planB,
    swap: (): void => {
      store.act({ action: { kind: "close" }, at: T0, by: owner, planId: planA });
      store.open({ at: T0, by: owner, cardId, id: planB, repo: null });
    },
  };
}

function countWaiterEntries(entries: readonly Readonly<{ readonly authorLogin: string }>[]): number {
  return entries.filter((entry): boolean => entry.authorLogin === "waiter").length;
}

interface SwapStep {
  readonly held: Readonly<HeldPlanRunner>;
  readonly notify: () => void;
  readonly post: () => void;
  readonly start: () => Promise<void>;
  readonly idle: () => Promise<void>;
  readonly swap: () => void;
}

async function runSwapStep(step: Readonly<SwapStep>): Promise<boolean> {
  await step.start();
  step.post();
  step.notify();
  await step.held.started;
  step.swap();
  const refused = step.held.checkDecide();
  step.held.release();
  await step.idle();
  return refused;
}

async function runPlanReplacedDuringSession(): Promise<ReplacementPlanOutcome> {
  const world = makeWorld();
  const planStore = new SqlitePlanStore(":memory:");
  const plans = replacePlan(planStore, world.cardId);
  const held = makeHeldPlanRunner();
  try {
    const router = world.makeRouter({
      owner: { id: userIdFromGithub(ONE), login: (): string => "alice" },
      plans: plansPortFor(planStore),
      runner: held.runner,
    });
    const checkDecideRefused = await runSwapStep({
      held,
      idle: async () => router.idle(),
      notify: () => {
        router.notify();
      },
      post: () => {
        postPing(world, "@waiter plan move on A");
      },
      start: async () => router.start(),
      swap: plans.swap,
    });
    return {
      checkDecideRefused,
      planBWorkCount: planStore.listWork(plans.planB).length,
      waiterCount: countWaiterEntries(world.chatStore.listEntriesAfter(world.cardId, ZERO)),
    };
  } finally {
    planStore.close();
    closeWorld(world);
  }
}

export { runPlanReplacedDuringSession };
