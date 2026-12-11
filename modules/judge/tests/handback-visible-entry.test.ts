import type { JudgeChatEntry, JudgePlans, JudgeReplies } from "../index.ts";
import { JudgeRouter, memoryChatPort } from "../index.ts";
import { expect, it, vi } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { runFinishedTrigger } from "../../triggers/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const ONE = 1;
const WAIT_MS = 1;
const timers = process.getBuiltinModule("node:timers/promises");

type ReplyPost = JudgeReplies["post"];
type ReplyPostInput = ReplyPost extends (input: infer Input) => unknown ? Readonly<Input> : never;

function ofKind<Id extends string>(raw: string, guard: (value: string) => value is Id): Id {
  if (!guard(raw)) {
    throw new TypeError(`bad id: ${raw}`);
  }
  return raw;
}

const OWNER = userIdFromGithub(ONE);
const CARD = ofKind("card-handback-visible", isCardId);
const PLAN = ofKind("plan-handback-visible", isPlanId);

function seedHandback(kitchen: Readonly<KitchenStore>): void {
  const trigger = runFinishedTrigger({
    at: AT,
    cardId: CARD,
    concern: "scope is unclear",
    machine: "host-a",
    outcome: "concern",
    planId: PLAN,
    role: "planner",
    runId: ofKind("run-handback-visible", isRunId),
    stepKey: null,
    workId: ofKind("work-handback-visible", isWorkId),
  });
  kitchen.insertEvent(trigger);
  kitchen.insertDisposition({
    at: AT,
    consumer: "router",
    eventId: trigger.id,
    filtered: false,
    handbacks: [],
    meta: { noteEntryId: null, planId: PLAN, role: "planner", runId: trigger.meta.runId, runOutcome: "concern" },
    outcome: "handed_to_judge",
    outcomeEventId: null,
    policyVersion: ONE,
    ruleId: "plan-router-v1",
    thread: `board:${CARD}`,
  });
}

function plansPort(store: Readonly<SqlitePlanStore>): JudgePlans {
  return {
    act: (input) => store.act(input),
    enqueueWork: (input) => store.enqueueWork(input),
    loadStateForCard: () => store.loadState(PLAN),
    open: (input) => store.open(input),
  };
}

interface Parts {
  readonly kitchen: Readonly<KitchenStore>;
  readonly plans: Readonly<SqlitePlanStore>;
  readonly post: ReplyPost;
}

function buildRouter(parts: Parts): JudgeRouter {
  return new JudgeRouter({
    caps: { maxParallel: ONE, maxPerHour: 10, timeoutMs: 60_000 },
    cards: { isLive: (): boolean => true },
    chat: memoryChatPort((): JudgeChatEntry[] => []),
    clock: { now: (): Date => new Date(AT) },
    guide: "Be helpful.",
    ids: { next: (): string => "judgesession00000001" },
    labels: { setAnswer: vi.fn<() => void>() },
    owner: { login: (): string => "owner" },
    pingIdFor: (): string => "unused",
    plans: plansPort(parts.plans),
    replies: { post: parts.post },
    runner: {
      check: async () => {
        await Promise.resolve();
        return { contextWindow: 128_000, model: "fake/model", ready: true };
      },
      run: async () => {
        await Promise.resolve();
        return { moves: [{ brief: "Retry", kind: "plan" }], ok: true, sessionFile: null, tokens: ONE };
      },
    },
    scheduler: {
      sleep: async (ms: number): Promise<void> => {
        await timers.setTimeout(Math.min(ms, WAIT_MS), null, { ref: false });
      },
    },
    store: parts.kitchen,
  });
}

async function runOnce(parts: Parts): Promise<void> {
  const router = buildRouter(parts);
  await router.start();
  await router.idle();
}

function crashOncePost(record: (text: string) => void): ReplyPost {
  const state = { crashed: false };
  return (input: ReplyPostInput) => {
    if (!state.crashed) {
      state.crashed = true;
      throw new ProcessCrash("crash after the judgment commit");
    }
    record(input.text);
    return "posted";
  };
}

function openStores(): Pick<Parts, "kitchen" | "plans"> {
  const kitchen = new KitchenStore(":memory:");
  const plans = new SqlitePlanStore(":memory:");
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: PLAN, repo: null });
  return { kitchen, plans };
}

async function replayTwice(parts: Parts): Promise<void> {
  await expect(runOnce(parts)).rejects.toThrow(ProcessCrash);
  await runOnce(parts);
}

async function postedAcrossReplay(): Promise<readonly string[]> {
  const stores = openStores();
  const posted: string[] = [];
  try {
    seedHandback(stores.kitchen);
    await replayTwice({
      ...stores,
      post: crashOncePost((text) => {
        posted.push(text);
      }),
    });
    return posted;
  } finally {
    stores.plans.close();
    stores.kitchen.close();
  }
}

it("posts exactly one Waiter entry for a handback answered with a plan move only", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await expect(postedAcrossReplay()).resolves.toStrictEqual([
    "The planner run raised a concern (scope is unclear). I queued a planner.",
  ]);
});
