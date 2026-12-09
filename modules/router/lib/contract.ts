import type { Clock, Scheduler } from "../../platform/index.ts";
import type { DispatcherTrigger, RouterDisposition } from "../../triggers/index.ts";
import type { PlanStore, RunId } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import type { ChatEntryId } from "../../chat/index.ts";

type ReadonlyRouterDisposition = Omit<Readonly<RouterDisposition>, "handbacks" | "meta"> & {
  readonly handbacks: readonly string[];
  readonly meta: Readonly<RouterDisposition["meta"]>;
};

export type PlanRouterPlans = Pick<
  PlanStore,
  "act" | "enqueueWork" | "listRuns" | "listWork" | "loadState" | "openPlanFor"
>;

export interface PlanRouterTriggers {
  readonly insertDisposition: (disposition: ReadonlyRouterDisposition) => void;
  readonly unhandledDispatcherTriggers: () => DispatcherTrigger[];
}

export interface PlanRouterNotes {
  readonly post: (input: { readonly cardId: CardId; readonly id: ChatEntryId; readonly text: string }) => void;
}

export interface PlanRouterDeps {
  readonly clock: Clock;
  readonly isHeld: (cardId: CardId) => boolean;
  readonly notes: PlanRouterNotes;
  readonly onError?: (error: unknown) => void;
  readonly plans: PlanRouterPlans;
  readonly scheduler: Scheduler;
  readonly triggers: PlanRouterTriggers;
  readonly wakeDispatcher: () => void;
  readonly wakeJudge: (cardId: CardId) => void;
}

export interface AdvanceSummary {
  readonly applied: readonly ("submit" | "close")[];
  readonly queued: readonly {
    readonly role: "verifier" | "implementer" | "reviewer";
    readonly stepKey: string | null;
  }[];
}

export interface TriggerRoutingOutcome {
  readonly noteEntryId: ChatEntryId | null;
  readonly route: "noted" | "handed_to_judge";
  readonly runId: RunId;
}
