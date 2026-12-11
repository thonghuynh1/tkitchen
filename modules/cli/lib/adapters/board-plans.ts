import { BackgroundScheduler, SystemClock, machineName } from "../../../platform/adapters.ts";
import type { BoardPlanChatDeps, PlanRouter } from "./board-plans-router.ts";
import type { Clock, Scheduler } from "../../../platform/index.ts";
import { Dispatcher, maxRunsFrom } from "../../../dispatcher/index.ts";
import { LocalTerminalPiLauncher, mintRandomRun } from "../../../dispatcher/adapters.ts";
import type { RunLauncher, RunMint } from "../../../dispatcher/index.ts";
import { buildBoardPlanRouter, buildMemberAnswerCheck } from "./board-plans-router.ts";
import { PLAN_LOOP } from "../../../plans/index.ts";
import type { PlanId } from "../../../plans/index.ts";
import { ProcessCrash } from "../../../platform/index.ts";
import type { TkServer } from "../../../board-http/index.ts";
import { chatRouterNotes } from "../../../router/adapters.ts";
import { runFinishedTrigger } from "../../../triggers/index.ts";
import { startTkServer } from "../../../board-http/adapters.ts";

interface BoardPlanRuntimeOptions extends BoardPlanChatDeps {
  readonly clock?: Readonly<Clock> | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly launcher?: Readonly<RunLauncher> | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly machine?: string | undefined;
  readonly maxRuns?: number | undefined;
  readonly mint?: RunMint | undefined;
  readonly scheduler?: Readonly<Scheduler> | undefined;
  readonly sessionRoot?: string | undefined;
  readonly wakeJudge: () => void;
}

interface BoardPlanRuntime {
  readonly dispatcher: Dispatcher;
  readonly planRouter: PlanRouter;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly tkServer: TkServer;
  readonly wakeDispatcher: () => void;
}

interface WakeBridge {
  readonly attach: (dispatcher: Readonly<Dispatcher>) => void;
  readonly flush: () => Promise<void>;
  readonly wake: () => void;
}

function errorLine(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function buildErrorLogger(log: ((line: string) => void) | undefined): (error: unknown) => void {
  return (error: unknown): void => {
    if (log) {
      log(errorLine(error));
    }
  };
}

async function runDispatcherWake(dispatcher: Readonly<Dispatcher>, onError: (error: unknown) => void): Promise<void> {
  try {
    await dispatcher.wake();
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    onError(error);
  }
}

function createWakeBridge(onError: (error: unknown) => void): WakeBridge {
  let active: Readonly<Dispatcher> | null = null;
  let pending: Promise<void> | null = null;
  return {
    attach: (dispatcher: Readonly<Dispatcher>): void => {
      active = dispatcher;
    },
    flush: async (): Promise<void> => {
      if (pending !== null) {
        await pending;
      }
    },
    wake: (): void => {
      if (active !== null) {
        pending = runDispatcherWake(active, onError);
      }
    },
  };
}

function resolveLauncher(
  options: BoardPlanRuntimeOptions,
  env: Readonly<Record<string, string | undefined>>,
): RunLauncher {
  if (options.launcher) {
    return options.launcher;
  }
  if (!options.env || typeof options.sessionRoot !== "string") {
    throw new TypeError("board plans: a local terminal launcher needs env and sessionRoot");
  }
  return new LocalTerminalPiLauncher({
    env,
    sessionRoot: options.sessionRoot,
    storedSession: (runId) => options.planStore.readRunSession(runId),
  });
}

interface BuildDispatcherInput {
  readonly clock: Readonly<Clock>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly onError: (error: unknown) => void;
  readonly options: BoardPlanRuntimeOptions;
  readonly planRouter: Readonly<PlanRouter>;
  readonly scheduler: Readonly<Scheduler>;
  readonly tkUrl: string;
}

function runModelFrom(env: Readonly<Record<string, string | undefined>>): string | null {
  const raw = env[PLAN_LOOP.workerModelEnv];
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  return trimmed;
}

function dispatcherNotesFrom(options: BoardPlanRuntimeOptions): {
  readonly notes?: ReturnType<typeof chatRouterNotes>;
} {
  if (options.chat) {
    return { notes: chatRouterNotes(options.chat, options.publishChatEntry) };
  }
  return {};
}

function buildDispatcher(input: BuildDispatcherInput): Dispatcher {
  const { clock, env, onError, options, planRouter, scheduler, tkUrl } = input;
  return new Dispatcher({
    ...dispatcherNotesFrom(options),
    announcer: {
      announce: (facts): void => {
        options.kitchenStore.insertEvent(runFinishedTrigger(facts));
      },
    },
    clock,
    launcher: resolveLauncher(options, env),
    machine: options.machine ?? machineName(),
    maxRuns: options.maxRuns ?? maxRunsFrom(env["TKITCHEN_MAX_RUNS"] ?? null),
    mint: options.mint ?? mintRandomRun,
    onError,
    onTrigger: (): void => {
      planRouter.wake();
    },
    runModel: runModelFrom(env),
    scheduler,
    store: options.planStore,
    tkUrl,
  });
}

async function stopAll(
  planRouter: Readonly<PlanRouter>,
  dispatcher: Readonly<Dispatcher>,
  tkServer: Readonly<TkServer>,
): Promise<void> {
  try {
    await planRouter.stop();
  } finally {
    try {
      await dispatcher.stop();
    } finally {
      await tkServer.close();
    }
  }
}

function afterPlanWrite(
  planRouter: Readonly<PlanRouter>,
  wakeDispatcher: () => void,
  onError: (error: unknown) => void,
): (planId: PlanId) => void {
  return (planId: PlanId): void => {
    try {
      planRouter.onPlanWrite(planId);
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      onError(error);
    } finally {
      wakeDispatcher();
    }
  };
}

async function startBoardPlanRuntime(options: BoardPlanRuntimeOptions): Promise<BoardPlanRuntime> {
  const clock = options.clock ?? new SystemClock();
  const scheduler = options.scheduler ?? new BackgroundScheduler();
  const env = options.env ?? {};
  const onError = buildErrorLogger(options.log);
  const wakeBridge = createWakeBridge(onError);
  const planRouter = buildBoardPlanRouter({
    chat: options.chat,
    clock,
    kitchenStore: options.kitchenStore,
    onError,
    planStore: options.planStore,
    publishChatEntry: options.publishChatEntry,
    scheduler,
    wakeDispatcher: wakeBridge.wake,
    wakeJudge: options.wakeJudge,
  });
  const tkServer = await startTkServer({
    clock,
    hasMemberAnswer: buildMemberAnswerCheck(options.planStore, options.cards, options.chatStore),
    onWrite: afterPlanWrite(planRouter, wakeBridge.wake, onError),
    store: options.planStore,
  });
  const dispatcher = buildDispatcher({ clock, env, onError, options, planRouter, scheduler, tkUrl: tkServer.url });
  wakeBridge.attach(dispatcher);
  return {
    dispatcher,
    planRouter,
    start: async (): Promise<void> => {
      await dispatcher.start();
      planRouter.wake();
      await dispatcher.wake();
    },
    stop: async (): Promise<void> => {
      try {
        await wakeBridge.flush();
      } finally {
        await stopAll(planRouter, dispatcher, tkServer);
      }
    },
    tkServer,
    wakeDispatcher: wakeBridge.wake,
  };
}

export { startBoardPlanRuntime };
export type { BoardPlanRuntime, BoardPlanRuntimeOptions };
