import type { Clock, Scheduler } from "../../modules/platform/index.ts";
import type { PlanId, RunId, WorkId } from "../../modules/plans/index.ts";
import type { SessionId, UserId } from "../../modules/identities/index.ts";
import { isPlanId, isRunId, isWorkId } from "../../modules/plans/index.ts";
import { isSessionId, isUserId } from "../../modules/identities/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import type { ChatEntryId } from "../../modules/chat/index.ts";
import { isCardId } from "../../modules/cards/index.ts";
import { isChatEntryId } from "../../modules/chat/index.ts";

const BASE_MS = Date.parse("2026-12-11T09:00:00.000Z");
const STEP_MS = 1000;
const ZERO = 0;
const PAD_SIX = 6;
const PAD_FOUR = 4;
const SESSION_MIN_LEN = 16;
const GITHUB_OWNER_ID = 7001;

function requireOwnerId(): UserId {
  const raw = `github:${String(GITHUB_OWNER_ID)}`;
  if (!isUserId(raw)) {
    throw new Error("owner id is invalid");
  }
  return raw;
}

const OWNER_ID = requireOwnerId();

const OWNER_VIEWER = {
  isOwner: true,
  user: { githubId: GITHUB_OWNER_ID, id: OWNER_ID, login: "owner" },
} as const;

function asCardId(raw: string): CardId {
  if (!isCardId(raw)) {
    throw new Error(`invalid card id: ${raw}`);
  }
  return raw;
}

function asPlanId(raw: string): PlanId {
  if (!isPlanId(raw)) {
    throw new Error(`invalid plan id: ${raw}`);
  }
  return raw;
}

function asRunId(raw: string): RunId {
  if (!isRunId(raw)) {
    throw new Error(`invalid run id: ${raw}`);
  }
  return raw;
}

function asWorkId(raw: string): WorkId {
  if (!isWorkId(raw)) {
    throw new Error(`invalid work id: ${raw}`);
  }
  return raw;
}

function asEntryId(raw: string): ChatEntryId {
  if (!isChatEntryId(raw)) {
    throw new Error(`invalid chat entry id: ${raw}`);
  }
  return raw;
}

function asSessionId(raw: string): SessionId {
  const normalized = `sess${raw.replaceAll(/[^A-Za-z0-9]/gu, "")}`.padEnd(SESSION_MIN_LEN, "0");
  if (!isSessionId(normalized)) {
    throw new Error(`invalid session id: ${normalized}`);
  }
  return normalized;
}

function padId(prefix: string, seed: number, seq: number): string {
  return `${prefix}${String(seed).padStart(PAD_FOUR, "0")}${String(seq).padStart(PAD_SIX, "0")}`;
}

interface VirtualSimClock extends Clock {
  readonly advanceMs: (ms: number) => string;
  readonly nextIso: () => string;
}

function createSimClock(): VirtualSimClock {
  let currentMs = BASE_MS;
  return {
    advanceMs: (ms: number): string => {
      currentMs += ms;
      return new Date(currentMs).toISOString();
    },
    nextIso: (): string => {
      currentMs += STEP_MS;
      return new Date(currentMs).toISOString();
    },
    now: (): Date => new Date(currentMs),
  };
}

async function waitSignal(signal: Readonly<AbortSignal>): Promise<void> {
  const deferred = Promise.withResolvers<null>();
  signal.addEventListener(
    "abort",
    (): void => {
      deferred.resolve(null);
    },
    { once: true },
  );
  await deferred.promise;
}

function createSimScheduler(): Scheduler {
  const controller = new AbortController();
  return {
    sleep: async (ms: number, signal?: Readonly<AbortSignal>): Promise<void> => {
      if (ms <= ZERO) {
        await Promise.resolve();
        return;
      }
      if (signal) {
        if (signal.aborted) {
          return;
        }
        await waitSignal(signal);
        return;
      }
      await waitSignal(controller.signal);
    },
  };
}

export {
  OWNER_ID,
  OWNER_VIEWER,
  asCardId,
  asEntryId,
  asPlanId,
  asRunId,
  asSessionId,
  asWorkId,
  createSimClock,
  createSimScheduler,
  padId,
};
export type { VirtualSimClock };
