import type { JudgeInput, JudgeOutcome, JudgePlans, JudgeRunner } from "../index.ts";
import {
  T0,
  closeWorld,
  holdKitchenWriteLock,
  judgeRows,
  makeWorld,
  openBusyKitchen,
  postPing,
} from "./router-world.ts";
import type { PlanId } from "../../plans/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const ZERO = 0;
const ONE = 1;
const TEN = 10;
const BUSY_TIMEOUT_MS = 250;
const BACKOFF_MS = 1000;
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

interface BackoffRunner {
  readonly checkDecide: () => boolean;
  readonly release: () => void;
  readonly runner: JudgeRunner;
  readonly started: Promise<boolean>;
}

function makeBackoffRunner(): BackoffRunner {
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
        moves: [{ kind: "reply", text: "Judged under plan A", to: pingSeq }, { kind: "plan" }],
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

interface BackoffSwapOutcome {
  readonly appliedSessions: number;
  readonly checkDecideAllowedBeforeLock: boolean;
  readonly checkDecideRefusedAfterSwap: boolean;
  readonly planBWorkCount: number;
  readonly waiterCount: number;
}

function countAppliedSessions(rows: readonly Readonly<Record<string, unknown>>[]): number {
  return rows.filter((row): boolean => row["status"] === "applied").length;
}

function countWaiterEntries(entries: readonly Readonly<{ readonly authorLogin: string }>[]): number {
  return entries.filter((entry): boolean => entry.authorLogin === "waiter").length;
}

interface BackoffScheduler {
  readonly enteredBackoff: Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
}

function wrapBackoffScheduler(base: Readonly<{ readonly sleep: (ms: number) => Promise<void> }>): BackoffScheduler {
  const entered = Promise.withResolvers<boolean>();
  return {
    enteredBackoff: entered.promise,
    sleep: async (ms: number): Promise<void> => {
      if (ms === BACKOFF_MS) {
        entered.resolve(true);
      }
      await base.sleep(ms);
    },
  };
}

interface PlanSwapHandle {
  readonly planB: PlanId;
  readonly swap: () => void;
}

function openPlanWithSwap(
  store: Readonly<SqlitePlanStore>,
  cardId: ReturnType<typeof makeWorld>["cardId"],
): PlanSwapHandle {
  const planA = requirePlanId("plan-backoff-a");
  const planB = requirePlanId("plan-backoff-b");
  const owner = { id: userIdFromGithub(ONE), kind: "owner" as const };
  store.open({ at: T0, by: owner, cardId, id: planA, repo: null });
  return {
    planB,
    swap: (): void => {
      store.act({ action: { kind: "close" }, at: T0, by: owner, planId: planA });
      store.open({ at: T0, by: owner, cardId, id: planB, repo: null });
    },
  };
}

interface BackoffDrive {
  readonly advanceAndFire: () => void;
  readonly backoff: Readonly<BackoffScheduler>;
  readonly held: Readonly<BackoffRunner>;
  readonly idle: () => Promise<void>;
  readonly lockKitchen: () => () => void;
  readonly startAndPing: () => Promise<void>;
  readonly swap: () => void;
}

async function releaseUnderLock(drive: Readonly<BackoffDrive>): Promise<void> {
  const unlock = drive.lockKitchen();
  try {
    drive.held.release();
    await drive.backoff.enteredBackoff;
  } finally {
    unlock();
  }
}

async function driveBackoffSwap(drive: Readonly<BackoffDrive>): Promise<{
  readonly checkDecideAllowedBeforeLock: boolean;
  readonly checkDecideRefusedAfterSwap: boolean;
}> {
  await drive.startAndPing();
  await drive.held.started;
  const checkDecideAllowedBeforeLock = !drive.held.checkDecide();
  await releaseUnderLock(drive);
  drive.swap();
  const checkDecideRefusedAfterSwap = drive.held.checkDecide();
  drive.advanceAndFire();
  await drive.idle();
  return { checkDecideAllowedBeforeLock, checkDecideRefusedAfterSwap };
}

function makeBackoffEnv(): {
  readonly close: () => void;
  readonly run: () => Promise<BackoffSwapOutcome>;
} {
  const world = makeWorld();
  const busyKitchen = openBusyKitchen(world.dir, () => world.clock.now().toISOString(), BUSY_TIMEOUT_MS);
  const planStore = new SqlitePlanStore(":memory:");
  const plans = openPlanWithSwap(planStore, world.cardId);
  const held = makeBackoffRunner();
  const backoff = wrapBackoffScheduler(world.clock);
  const router = world.makeRouter({
    owner: { id: userIdFromGithub(ONE), login: (): string => "alice" },
    plans: plansPortFor(planStore),
    runner: held.runner,
    scheduler: backoff,
    store: busyKitchen,
  });
  return {
    close: (): void => {
      busyKitchen.close();
      planStore.close();
      closeWorld(world);
    },
    run: async (): Promise<BackoffSwapOutcome> => {
      const checks = await driveBackoffSwap({
        advanceAndFire: (): void => {
          world.clock.advance(BACKOFF_MS);
          world.clock.fireTimers();
        },
        backoff,
        held,
        idle: async () => router.idle(),
        lockKitchen: (): (() => void) => holdKitchenWriteLock(world.dir),
        startAndPing: async (): Promise<void> => {
          await router.start();
          postPing(world, "@waiter plan move during busy backoff");
          router.notify();
        },
        swap: plans.swap,
      });
      return {
        ...checks,
        appliedSessions: countAppliedSessions(judgeRows(world).sessions),
        planBWorkCount: planStore.listWork(plans.planB).length,
        waiterCount: countWaiterEntries(world.chatStore.listEntriesAfter(world.cardId, ZERO)),
      };
    },
  };
}

async function runPlanReplacedDuringCommitBackoff(): Promise<BackoffSwapOutcome> {
  const env = makeBackoffEnv();
  try {
    return await env.run();
  } finally {
    env.close();
  }
}

export { runPlanReplacedDuringCommitBackoff };
