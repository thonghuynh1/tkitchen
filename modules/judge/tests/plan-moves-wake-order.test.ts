import type { JudgeChatEntry, JudgePlans, JudgeReplies } from "../index.ts";
import { JudgeRouter, memoryChatPort } from "../index.ts";
import { expect, it, vi } from "vitest";
import { KitchenStore } from "../../triggers/adapters.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const ONE = 1;
const NONE = 0;
const RETRY_WAIT_MS = 1;
const ENTRY = "entry-ping-000001";
const PING_KEY = "ping-wake-order-01";
const timers = process.getBuiltinModule("node:timers/promises");

type ReplyPost = JudgeReplies["post"];

function ofKind<Id extends string>(raw: string, guard: (value: string) => value is Id): Id {
  if (!guard(raw)) {
    throw new TypeError(`bad id: ${raw}`);
  }
  return raw;
}

const OWNER = userIdFromGithub(ONE);
const CARD = ofKind("card-wake-order-001", isCardId);
const PLAN = ofKind("plan-wake-order-001", isPlanId);
const LINE: JudgeChatEntry = {
  at: AT,
  authorLogin: "owner",
  entryId: ENTRY,
  replyToId: null,
  seq: ONE,
  text: "@waiter draft a plan",
};

function seedPing(kitchen: Readonly<KitchenStore>): void {
  kitchen.insertEvent({
    actor: OWNER,
    addressed: "direct",
    at: AT,
    channel: null,
    human: true,
    id: PING_KEY,
    machine: "host-a",
    meta: { cardId: CARD, entryId: ENTRY, seq: ONE },
    source: "board",
    text: LINE.text,
    threads: [`board:${CARD}`],
    url: null,
  });
}

function buildRouter(parts: {
  readonly kitchen: Readonly<KitchenStore>;
  readonly plans: JudgePlans;
  readonly post: ReplyPost;
}): JudgeRouter {
  return new JudgeRouter({
    caps: { maxParallel: ONE, maxPerHour: 10, timeoutMs: 60_000 },
    cards: { isLive: (): boolean => true },
    chat: memoryChatPort((): JudgeChatEntry[] => [{ ...LINE }]),
    clock: { now: (): Date => new Date(AT) },
    guide: "Be helpful.",
    ids: { next: (): string => "judgesession00000001" },
    labels: { setAnswer: vi.fn<() => void>() },
    owner: { login: (): string => "owner" },
    pingIdFor: (): string => PING_KEY,
    plans: parts.plans,
    replies: { post: parts.post },
    runner: {
      check: async () => {
        await Promise.resolve();
        return { contextWindow: 128_000, model: "fake/model", ready: true };
      },
      run: async () => {
        await Promise.resolve();
        return {
          moves: [
            { kind: "reply", text: "Drafting.", to: ONE },
            { brief: "Draft rev 1", kind: "plan" },
          ],
          ok: true,
          sessionFile: null,
          tokens: ONE,
        };
      },
    },
    scheduler: {
      sleep: async (ms: number): Promise<void> => {
        await timers.setTimeout(Math.min(ms, RETRY_WAIT_MS), null, { ref: false });
      },
    },
    store: parts.kitchen,
  });
}

function recordingPlans(store: Readonly<SqlitePlanStore>, record: (step: string) => void): JudgePlans {
  return {
    act: (input) => store.act(input),
    enqueueWork: (input) => store.enqueueWork(input),
    loadStateForCard: () => store.loadState(PLAN),
    onWorkQueued: (): void => {
      record("wake");
    },
    open: (input) => store.open(input),
  };
}

function flakyPost(record: (step: string) => void, failuresLeft: number): ReplyPost {
  const failures = { left: failuresLeft };
  return (): "posted" => {
    record("publish");
    if (failures.left > NONE) {
      failures.left -= ONE;
      throw new Error("publish failed");
    }
    return "posted";
  };
}

async function runTimeline(
  stores: { readonly kitchen: Readonly<KitchenStore>; readonly plans: Readonly<SqlitePlanStore> },
  failuresLeft: number,
): Promise<readonly string[]> {
  const timeline: string[] = [];
  function record(step: string): void {
    timeline.push(step);
  }
  const router = buildRouter({
    kitchen: stores.kitchen,
    plans: recordingPlans(stores.plans, record),
    post: flakyPost(record, failuresLeft),
  });
  try {
    seedPing(stores.kitchen);
    await router.start();
    await router.idle();
    return timeline;
  } finally {
    await router.stop();
  }
}

async function judgeOnce(failuresLeft: number): Promise<readonly string[]> {
  const kitchen = new KitchenStore(":memory:");
  const plans = new SqlitePlanStore(":memory:");
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: PLAN, repo: null });
  try {
    return await runTimeline({ kitchen, plans }, failuresLeft);
  } finally {
    plans.close();
    kitchen.close();
  }
}

it("publishes the Waiter reply before waking the dispatcher", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await expect(judgeOnce(NONE)).resolves.toStrictEqual(["publish", "wake"]);
});

it("still wakes the dispatcher when publishing the reply fails", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await expect(judgeOnce(ONE)).resolves.toStrictEqual(["publish", "wake", "publish", "wake"]);
});
