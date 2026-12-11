import type { PlanId, PlanState, RunId, WorkId } from "../../modules/plans/index.ts";
import type { AgentsFakeLauncher } from "./agents-sim-launcher.ts";
import type { AgentsStoreBundle } from "./agents-sim-world.ts";
import { Dispatcher } from "../../modules/dispatcher/index.ts";
import { PLAN_LOOP } from "../../modules/plans/index.ts";
import { PlanRouter } from "../../modules/router/index.ts";
import { ProcessCrash } from "../../modules/platform/index.ts";
import type { RunMint } from "../../modules/dispatcher/index.ts";
import type { Scheduler } from "../../modules/platform/index.ts";
import type { VirtualSimClock } from "./agents-sim-ids.ts";
import { chatRouterNotes } from "../../modules/router/adapters.ts";
import { runFinishedTrigger } from "../../modules/triggers/index.ts";
import { startTkServer } from "../../modules/board-http/adapters.ts";

const MAX_RUNS = 3;
const ONE = 1;
const UPLOAD_EXTRA_BYTES = 1024;
const HTTP_TOO_LARGE = 413;

const OVERSIZED_UPLOAD = Buffer.alloc(PLAN_LOOP.uploadCapBytes + UPLOAD_EXTRA_BYTES, ONE);

interface BuildStationsInput {
  readonly clock: () => VirtualSimClock;
  readonly launcher: () => AgentsFakeLauncher;
  readonly mint: RunMint;
  readonly onJudgeWoken: () => void;
  readonly scheduler: () => Scheduler;
  readonly stores: AgentsStoreBundle;
}

function noop(): void {
  Object.freeze({});
}

function buildSimStations(input: BuildStationsInput): {
  readonly dispatcher: Dispatcher;
  readonly planRouter: PlanRouter;
} {
  const { clock, launcher, mint, onJudgeWoken, scheduler, stores } = input;
  const simClock = { now: (): Date => clock().now() };
  const planRouter = new PlanRouter({
    clock: simClock,
    isHeld: (): boolean => false,
    notes: chatRouterNotes(stores.chat()),
    plans: stores.plans(),
    scheduler: scheduler(),
    triggers: stores.kitchen(),
    wakeDispatcher: noop,
    wakeJudge: onJudgeWoken,
  });
  const dispatcher = new Dispatcher({
    announcer: {
      announce: (facts): void => {
        stores.kitchen().insertEvent(runFinishedTrigger(facts));
      },
    },
    clock: simClock,
    launcher: launcher(),
    machine: "sim-host",
    maxRuns: MAX_RUNS,
    mint,
    notes: chatRouterNotes(stores.chat()),
    onError: (error): void => {
      if (error instanceof ProcessCrash) {
        throw error;
      }
    },
    onTrigger: noop,
    scheduler: scheduler(),
    store: stores.plans(),
    tkUrl: "http://127.0.0.1:41000",
  });
  return { dispatcher, planRouter };
}

interface OversizedUploadInput {
  readonly clock: () => VirtualSimClock;
  readonly planId: PlanId;
  readonly stores: AgentsStoreBundle;
  readonly token: string;
}

async function verifyOversizedUploadReturns413(input: OversizedUploadInput): Promise<boolean> {
  const server = await startTkServer({
    clock: { now: (): Date => input.clock().now() },
    hasMemberAnswer: (): boolean => false,
    onWrite: noop,
    store: input.stores.plans(),
  });
  try {
    const response = await fetch(`${server.url}/v1/tk/plans/${input.planId}/work/session`, {
      body: OVERSIZED_UPLOAD,
      headers: {
        authorization: `Bearer ${input.token}`,
        "content-type": "application/gzip",
        "x-context-tokens": "50000",
        "x-executor": "pi",
        "x-model": "sim-model",
        "x-session-id": "oversized-session",
      },
      method: "POST",
    });
    return response.status === HTTP_TOO_LARGE;
  } finally {
    await server.close();
  }
}

interface EscalationTriggerInput {
  readonly at: string;
  readonly cardId: PlanState["plan"]["cardId"];
  readonly planId: PlanId;
  readonly runId: RunId;
  readonly stores: AgentsStoreBundle;
  readonly workId: WorkId;
}

function insertVerifierEscalationTrigger(input: EscalationTriggerInput): ReturnType<typeof runFinishedTrigger> {
  const trigger = runFinishedTrigger({
    at: input.at,
    cardId: input.cardId,
    concern: null,
    machine: "sim-host",
    outcome: "clean",
    planId: input.planId,
    role: "verifier",
    runId: input.runId,
    stepKey: null,
    workId: input.workId,
  });
  input.stores.kitchen().insertEvent(trigger);
  return trigger;
}

export { buildSimStations, insertVerifierEscalationTrigger, verifyOversizedUploadReturns413 };
