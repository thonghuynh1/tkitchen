import type { BoardClock, StoreBundle } from "./plans-move-e2e-board.ts";
import type { CardId, ChatEntryId, RunId } from "./plans-move-e2e-types.ts";
import type { JudgeMove, JudgePlans } from "../../modules/judge/index.ts";
import { MAX_RUNS, PAD_FOUR, PORT_BASE, ZERO, asChatEntryId, asRunId, tryCardId } from "./plans-move-e2e-types.ts";
import { replayPlanMoves, waiterReplyId } from "../../modules/judge/index.ts";
import { Dispatcher } from "../../modules/dispatcher/index.ts";
import type { FakeRunLauncher } from "../doubles/sim-run-launcher.ts";
import type { KitchenStore } from "../../modules/triggers/adapters.ts";
import { PlanRouter } from "../../modules/router/index.ts";
import type { RunMint } from "../../modules/dispatcher/index.ts";
import { chatRouterNotes } from "../../modules/router/adapters.ts";
import { makeBoardClock } from "./plans-move-e2e-board.ts";
import { runFinishedTrigger } from "../../modules/triggers/index.ts";

interface StationCallbacks {
  readonly clock: () => BoardClock;
  readonly hasEmittedRun: (runId: RunId) => boolean;
  readonly hostPort: () => number;
  readonly launcher: () => FakeRunLauncher;
  readonly markEmittedRun: (runId: RunId) => void;
  readonly nextMintSeq: () => number;
  readonly onDuplicateTrigger: () => void;
  readonly onJudgeWoken: () => void;
  readonly onMintedToken: (runId: RunId, token: string) => void;
  readonly seed: () => number;
}

interface StationBundle {
  readonly dispatcher: () => Dispatcher;
  readonly planRouter: () => PlanRouter;
}

function makeNoopScheduler(): { readonly sleep: (ms: number) => Promise<void> } {
  return {
    sleep: async (): Promise<void> => {
      await Promise.resolve();
    },
  };
}

function noop(): void {
  Object.freeze({});
}

function rethrowUnknown(error: unknown): never {
  if (error instanceof Error) {
    throw error;
  }
  throw new Error(String(error));
}

function buildMint(callbacks: StationCallbacks): RunMint {
  return () => {
    const seq = callbacks.nextMintSeq();
    const seed = callbacks.seed();
    const runId = asRunId(`run-e2e-${String(seed)}-${String(seq).padStart(PAD_FOUR, "0")}`);
    const token = `tok-e2e-${String(seed)}-${String(seq).padStart(PAD_FOUR, "0")}`;
    callbacks.onMintedToken(runId, token);
    return { runId, token };
  };
}

function hasUnpostedSession(kitchen: Readonly<KitchenStore>, cardId: CardId): boolean {
  for (const session of kitchen.unpostedSessions()) {
    if (session.cardId === cardId) {
      return true;
    }
  }
  return false;
}

function buildE2eStations(stores: StoreBundle, callbacks: StationCallbacks): StationBundle {
  const planRouter = new PlanRouter({
    clock: makeBoardClock(callbacks.clock()),
    isHeld: (cardId): boolean => hasUnpostedSession(stores.kitchen(), cardId),
    notes: chatRouterNotes(stores.chat()),
    plans: stores.plans(),
    scheduler: makeNoopScheduler(),
    triggers: stores.kitchen(),
    wakeDispatcher: noop,
    wakeJudge: (): void => {
      callbacks.onJudgeWoken();
    },
  });
  const dispatcher = new Dispatcher({
    announcer: {
      announce: (facts): void => {
        if (callbacks.hasEmittedRun(facts.runId)) {
          callbacks.onDuplicateTrigger();
        }
        callbacks.markEmittedRun(facts.runId);
        stores.kitchen().insertEvent(runFinishedTrigger(facts));
      },
    },
    clock: makeBoardClock(callbacks.clock()),
    launcher: callbacks.launcher(),
    machine: "sim-host",
    maxRuns: MAX_RUNS,
    mint: buildMint(callbacks),
    onError: rethrowUnknown,
    onTrigger: noop,
    scheduler: makeNoopScheduler(),
    store: stores.plans(),
    tkUrl: `http://127.0.0.1:${String(PORT_BASE + callbacks.hostPort())}`,
  });
  return {
    dispatcher: (): Dispatcher => dispatcher,
    planRouter: (): PlanRouter => planRouter,
  };
}

function buildJudgePlansPort(stores: StoreBundle): JudgePlans {
  return {
    act: (input) => stores.plans().act(input),
    enqueueWork: (input) => stores.plans().enqueueWork(input),
    loadState: (planId) => stores.plans().loadState(planId),
    loadStateForCard: (cardKey) => {
      const validCardId = tryCardId(cardKey);
      if (validCardId === null) {
        return null;
      }
      const open = stores.plans().openPlanFor(validCardId);
      if (open === null) {
        return null;
      }
      return stores.plans().loadState(open.id);
    },
    open: (input) => stores.plans().open(input),
  };
}

function parseReplyMove(fields: ReadonlyMap<string, unknown>): JudgeMove | null {
  const text = fields.get("text");
  const to = fields.get("to");
  if (typeof text === "string" && typeof to === "number") {
    return { kind: "reply", text, to };
  }
  return null;
}

function parsePlanMove(fields: ReadonlyMap<string, unknown>): JudgeMove {
  const brief = fields.get("brief");
  if (typeof brief === "string") {
    return { brief, kind: "plan" };
  }
  return { kind: "plan" };
}

function parseSingleMove(item: unknown): JudgeMove | null {
  if (typeof item !== "object" || item === null) {
    return null;
  }
  const fields = new Map<string, unknown>(Object.entries(item));
  const kind = fields.get("kind");
  if (kind === "reply") {
    return parseReplyMove(fields);
  }
  if (kind === "plan") {
    return parsePlanMove(fields);
  }
  return null;
}

function parseStoredMoves(raw: string | null): JudgeMove[] {
  const parsed: unknown = JSON.parse(raw ?? "[]");
  if (!Array.isArray(parsed)) {
    return [];
  }
  const moves: JudgeMove[] = [];
  for (const item of parsed) {
    const move = parseSingleMove(item);
    if (move !== null) {
      moves.push(move);
    }
  }
  return moves;
}

interface ReplayInput {
  readonly at: string;
  readonly cardId: CardId;
  readonly pingEntryId: ChatEntryId;
  readonly stores: () => StoreBundle;
}

function replayUnpostedSessions(input: ReplayInput): void {
  const stores = input.stores();
  const plansPort = buildJudgePlansPort(stores);
  for (const session of stores.kitchen().unpostedSessions()) {
    const moves = parseStoredMoves(session.movesJson);
    replayPlanMoves({
      at: input.at,
      cardKey: session.cardId,
      moves,
      plans: plansPort,
      sessionKey: session.id,
    });
    stores.chat().postWaiterEntry({
      cardId: input.cardId,
      id: asChatEntryId(waiterReplyId(session.id, ZERO)),
      replyToId: input.pingEntryId,
      text: "Starting planner.",
    });
    stores.kitchen().markPosted(session.id, "posted", input.at);
  }
}

export { buildE2eStations, replayUnpostedSessions };
export type { StationBundle, StationCallbacks };
